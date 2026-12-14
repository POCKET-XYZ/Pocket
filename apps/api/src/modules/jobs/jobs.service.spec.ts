import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../../common/types/auth';
import type { PrismaService } from '../../prisma/prisma.service';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateJobDto } from './dto/create-job.dto';
import { JobDatesDto } from './dto/job-dates.dto';
import { IDENTITY_TO_PUBLISH, JobsService } from './jobs.service';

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

function futureDate(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

const dto: CreateJobDto = {
  title: 'Outbound campaign for our wallet',
  description: 'x'.repeat(60),
  category: 'sales',
  deliverables: 'A list of 200 qualified leads',
  budget: 500,
  deadline: futureDate(30),
  milestones: [
    {
      title: 'Lead list',
      description: '200 qualified leads with contact details',
      acceptanceCriteria: 'Every lead has a role, a company and a verified email',
      amount: 300,
      dueDate: futureDate(10),
    },
    {
      title: 'Outreach sequences',
      description: 'Three sequences loaded in the tool',
      acceptanceCriteria: 'Sequences are live and sending',
      amount: 200,
      dueDate: futureDate(25),
    },
  ],
};

describe('JobsService', () => {
  let prisma: {
    job: {
      create: jest.Mock;
      findMany: jest.Mock;
      findUnique: jest.Mock;
      count: jest.Mock;
      update: jest.Mock;
      updateMany: jest.Mock;
      deleteMany: jest.Mock;
      findUniqueOrThrow: jest.Mock;
    };
    jobMilestone: {
      deleteMany: jest.Mock;
      createMany: jest.Mock;
      findFirst: jest.Mock;
      updateMany: jest.Mock;
    };
    jobKpi: { deleteMany: jest.Mock; createMany: jest.Mock };
    application: { updateMany: jest.Mock };
    user: { findUnique: jest.Mock };
    $transaction: jest.Mock;
  };
  let service: JobsService;

  beforeEach(() => {
    prisma = {
      job: {
        create: jest.fn(),
        findMany: jest.fn().mockReturnValue([]),
        findUnique: jest.fn(),
        count: jest.fn().mockReturnValue(0),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn(),
      },
      jobMilestone: {
        deleteMany: jest.fn(),
        createMany: jest.fn(),
        findFirst: jest.fn().mockResolvedValue(null),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      jobKpi: { deleteMany: jest.fn(), createMany: jest.fn() },
      application: { updateMany: jest.fn() },
      // The startup the account acts as.
      user: { findUnique: jest.fn().mockResolvedValue({ activeStartupId: 'profile-1', verificationStatus: 'approved' }) },
      // A batch runs its operations; an interactive one runs with the client.
      $transaction: jest.fn((arg: unknown) =>
        typeof arg === 'function' ? (arg as (tx: unknown) => unknown)(prisma) : arg,
      ),
    };
    service = new JobsService(prisma as unknown as PrismaService);
  });

  describe('what the form sends', () => {
    /** The errors the validation pipe would answer for this body. */
    async function problems(body: object): Promise<string[]> {
      const errors = await validate(plainToInstance(CreateJobDto, body), {
        whitelist: true,
        forbidNonWhitelisted: true,
      });
      const flatten = (list: typeof errors): string[] =>
        list.flatMap((error) => [
          ...Object.values(error.constraints ?? {}),
          ...flatten(error.children ?? []),
        ]);
      return flatten(errors);
    }

    it('refuses a milestone under 1 USDC, which no contract could pay', async () => {
      const [first, second] = dto.milestones;
      const split = (amount: number) => ({
        ...dto,
        milestones: [
          { ...first, amount: 500 - amount },
          { ...second, amount },
        ],
      });
      await expect(problems(split(0.5))).resolves.toEqual([
        expect.stringContaining('amount'),
      ]);
      await expect(problems(split(1))).resolves.toEqual([]);
    });

    it('takes a job with no KPIs', async () => {
      await expect(problems(dto)).resolves.toEqual([]);
    });

    it('takes up to 10 KPIs with an optional target and unit', async () => {
      const kpis: object[] = Array.from({ length: 10 }, (_, i) => ({
        name: `KPI ${i + 1}`,
      }));
      kpis[0] = { name: 'Qualified leads', target: '50 per month', unit: 'leads' };
      await expect(problems({ ...dto, kpis })).resolves.toEqual([]);
    });

    it('refuses more than 10 KPIs', async () => {
      const kpis = Array.from({ length: 11 }, (_, i) => ({ name: `KPI ${i + 1}` }));
      await expect(problems({ ...dto, kpis })).resolves.not.toEqual([]);
    });

    it.each([
      ['without a name', { target: '50' }],
      ['with a one letter name', { name: 'x' }],
      ['with a target too long', { name: 'Leads', target: 'x'.repeat(81) }],
      ['with a unit too long', { name: 'Leads', unit: 'x'.repeat(31) }],
      ['with a field nobody asked for', { name: 'Leads', weight: 3 }],
      [
        'with a negative target',
        { name: 'Leads', targetValue: -1, direction: 'more_is_better' },
      ],
      [
        'with a target that is not a number',
        { name: 'Leads', targetValue: 'many', direction: 'more_is_better' },
      ],
      [
        'with a direction nobody knows',
        { name: 'Leads', targetValue: 5, direction: 'up' },
      ],
    ])('refuses a KPI %s', async (_label, kpi) => {
      await expect(problems({ ...dto, kpis: [kpi] })).resolves.not.toEqual([]);
    });

    it('stores the KPIs in order, trimmed', async () => {
      await service.create(startup, {
        ...dto,
        kpis: [
          { name: ' Qualified leads ', target: '50 per month', unit: 'leads' },
          { name: 'Reply rate', target: '  ', unit: '%' },
        ],
      });
      const { data } = prisma.job.create.mock.calls[0][0];
      expect(data.kpis).toEqual({
        create: [
          { name: 'Qualified leads', target: '50 per month', unit: 'leads', position: 0 },
          { name: 'Reply rate', unit: '%', position: 1 },
        ],
      });
    });

    it('stores a numeric target with the way that is better', async () => {
      await service.create(startup, {
        ...dto,
        kpis: [
          {
            name: 'Qualified leads',
            targetValue: 100,
            direction: 'more_is_better',
            unit: 'leads',
          },
          {
            name: 'Cost per lead',
            targetValue: 0,
            direction: 'less_is_better',
            unit: 'USDC',
          },
        ],
      });
      const { data } = prisma.job.create.mock.calls[0][0];
      expect(data.kpis.create).toEqual([
        {
          name: 'Qualified leads',
          targetValue: 100,
          direction: 'more_is_better',
          unit: 'leads',
          position: 0,
        },
        {
          name: 'Cost per lead',
          targetValue: 0,
          direction: 'less_is_better',
          unit: 'USDC',
          position: 1,
        },
      ]);
    });

    it.each([
      ['a target without a direction', { name: 'Leads', targetValue: 100 }],
      [
        'a direction without a target',
        { name: 'Leads', direction: 'less_is_better' as const },
      ],
    ])('refuses %s', async (_label, kpi) => {
      await expect(service.create(startup, { ...dto, kpis: [kpi] })).rejects.toThrow(
        'van juntas',
      );
      expect(prisma.job.create).not.toHaveBeenCalled();
    });

    it('refuses a target of 0 when more is better', async () => {
      await expect(
        service.create(startup, {
          ...dto,
          kpis: [{ name: 'Leads', targetValue: 0, direction: 'more_is_better' }],
        }),
      ).rejects.toThrow('menos es mejor');
    });

    it('refuses the same KPI twice', async () => {
      await expect(
        service.create(startup, {
          ...dto,
          kpis: [{ name: 'Qualified leads' }, { name: 'qualified LEADS' }],
        }),
      ).rejects.toThrow('aparece dos veces');
      expect(prisma.job.create).not.toHaveBeenCalled();
    });

    it('refuses a name that is only spaces', async () => {
      await expect(
        service.create(startup, { ...dto, kpis: [{ name: '    ' }] }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('create', () => {
    it('posts a job owned by the startup', async () => {
      await service.create(startup, dto);
      expect(prisma.job.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          startupId: 'startup-1',
          title: dto.title,
          deadline: new Date(dto.deadline),
          status: 'open',
          publishedAt: expect.any(Date),
        }),
      });
    });

    it('saves a draft that is not on the board yet', async () => {
      await service.create(startup, { ...dto, draft: true });
      const { data } = prisma.job.create.mock.calls[0][0];
      expect(data).toEqual(
        expect.objectContaining({ status: 'draft', publishedAt: null, title: dto.title }),
      );
      expect(data).not.toHaveProperty('draft');
    });

    it('checks a draft like a job: the plan still has to add up', async () => {
      await expect(
        service.create(startup, { ...dto, budget: 600, draft: true }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.job.create).not.toHaveBeenCalled();
    });

    it('refuses a specialist', async () => {
      await expect(service.create(specialist, dto)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('refuses a deadline in the past', async () => {
      await expect(
        service.create(startup, { ...dto, deadline: '2020-01-01' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.job.create).not.toHaveBeenCalled();
    });

    it('accepts a deadline of today', async () => {
      const today = new Date().toISOString().slice(0, 10);
      await service.create(startup, {
        ...dto,
        deadline: today,
        milestones: dto.milestones.map((milestone) => ({ ...milestone, dueDate: today })),
      });
      expect(prisma.job.create).toHaveBeenCalled();
    });

    it('refuses milestones that do not add up to the budget', async () => {
      await expect(
        service.create(startup, { ...dto, budget: 600 }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.job.create).not.toHaveBeenCalled();
    });

    it('refuses a milestone due after the job deadline', async () => {
      await expect(
        service.create(startup, {
          ...dto,
          milestones: [{ ...dto.milestones[0], amount: 500, dueDate: futureDate(60) }],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.job.create).not.toHaveBeenCalled();
    });

    it('stores the milestones in order, with their acceptance criteria', async () => {
      await service.create(startup, dto);
      expect(prisma.job.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            milestones: {
              create: [
                expect.objectContaining({ title: 'Lead list', position: 0 }),
                expect.objectContaining({ title: 'Outreach sequences', position: 1 }),
              ],
            },
          }),
        }),
      );
    });

    it('requires a startup profile first', async () => {
      prisma.user.findUnique.mockResolvedValue({ activeStartupId: null });
      await expect(service.create(startup, dto)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(prisma.job.create).not.toHaveBeenCalled();
    });

    it('asks a company that has not verified its identity to do it before publishing', async () => {
      prisma.user.findUnique.mockResolvedValue({
        activeStartupId: 'profile-1',
        verificationStatus: 'pending',
      });
      await expect(service.create(startup, dto)).rejects.toThrow(IDENTITY_TO_PUBLISH);
      expect(prisma.job.create).not.toHaveBeenCalled();
    });

    it('lets that company save the job as a draft meanwhile', async () => {
      prisma.user.findUnique.mockResolvedValue({
        activeStartupId: 'profile-1',
        verificationStatus: 'pending',
      });
      await service.create(startup, { ...dto, draft: true });
      expect(prisma.job.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ status: 'draft', publishedAt: null }),
      });
    });
  });

  describe('board', () => {
    it('lists only open jobs, latest posted first', async () => {
      await service.board({});
      expect(prisma.job.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { status: 'open' },
          orderBy: [
            { publishedAt: { sort: 'desc', nulls: 'last' } },
            { createdAt: 'desc' },
          ],
          take: 20,
          skip: 0,
        }),
      );
    });

    it('filters by category and free text', async () => {
      await service.board({ category: 'growth', search: '  wallet ' });
      expect(prisma.job.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            status: 'open',
            category: 'growth',
            OR: [
              { title: { contains: 'wallet', mode: 'insensitive' } },
              { description: { contains: 'wallet', mode: 'insensitive' } },
            ],
          },
        }),
      );
    });

    it('flattens who posted the job and how many applied', async () => {
      prisma.job.findMany.mockReturnValue([
        {
          id: 'job-1',
          title: 'A job',
          startup: { startupProfile: { companyName: 'Acme', logoUrl: null } },
          _count: { applications: 3 },
        },
      ]);
      prisma.job.count.mockReturnValue(1);

      const board = await service.board({});

      expect(board.total).toBe(1);
      expect(board.items[0]).toEqual({
        id: 'job-1',
        title: 'A job',
        startup: { companyName: 'Acme', logoUrl: null },
        applicationCount: 3,
      });
    });
  });

  describe('close', () => {
    it('closes an open job and rejects the applications still waiting', async () => {
      prisma.job.findUnique.mockResolvedValue({
        id: 'job-1',
        startupId: 'startup-1',
        status: 'open',
      });

      await service.close(startup, 'job-1');

      expect(prisma.job.updateMany).toHaveBeenCalledWith({
        where: { id: 'job-1', status: 'open' },
        data: { status: 'closed' },
      });
      expect(prisma.application.updateMany).toHaveBeenCalledWith({
        where: { jobId: 'job-1', status: 'submitted' },
        data: expect.objectContaining({ status: 'rejected' }),
      });
    });

    it('does not close a job that already has someone hired', async () => {
      prisma.job.findUnique.mockResolvedValue({
        id: 'job-1',
        startupId: 'startup-1',
        status: 'in_progress',
      });
      await expect(service.close(startup, 'job-1')).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it("does not close another startup's job", async () => {
      prisma.job.findUnique.mockResolvedValue({
        id: 'job-1',
        startupId: 'startup-2',
        status: 'open',
      });
      await expect(service.close(startup, 'job-1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('fails when the job does not exist', async () => {
      prisma.job.findUnique.mockResolvedValue(null);
      await expect(service.close(startup, 'missing')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('a job only its startup sees', () => {
    const draft = {
      id: 'job-1',
      startupId: 'startup-1',
      status: 'draft',
      deadline: new Date(futureDate(30)),
      startupProfileId: 'profile-1',
      startupProfile: { id: 'profile-1', companyName: 'Vaquita', logoUrl: null },
      startup: { startupProfile: { companyName: 'Vaquita', logoUrl: null } },
      _count: { applications: 0 },
      milestones: [],
      kpis: [],
      reportTemplate: null,
    };
    const manager: AuthUser = { sub: 'manager-1', role: 'manager', stellarAddress: 'GM' };
    const other: AuthUser = { sub: 'startup-2', role: 'startup', stellarAddress: 'GO' };

    describe('detail', () => {
      it('shows a draft to its startup and to managers', async () => {
        prisma.job.findUnique.mockResolvedValue(draft);
        await expect(service.detail('job-1', startup)).resolves.toMatchObject({
          status: 'draft',
        });
        await expect(service.detail('job-1', manager)).resolves.toMatchObject({
          status: 'draft',
        });
      });

      it.each([
        ['anyone signed out', undefined],
        ['a specialist', specialist],
        ['another startup', other],
      ])('answers %s as if the draft did not exist', async (_who, user) => {
        prisma.job.findUnique.mockResolvedValue(draft);
        await expect(service.detail('job-1', user)).rejects.toBeInstanceOf(
          NotFoundException,
        );
      });

      it('shows a posted job to anyone', async () => {
        prisma.job.findUnique.mockResolvedValue({ ...draft, status: 'open' });
        await expect(service.detail('job-1')).resolves.toMatchObject({ status: 'open' });
      });
    });

    describe('update', () => {
      it('replaces the draft, its milestones and its KPIs', async () => {
        prisma.job.findUnique.mockResolvedValue(draft);
        await service.update(startup, 'job-1', {
          ...dto,
          kpis: [{ name: 'Views', targetValue: 1000, direction: 'more_is_better' }],
        });
        expect(prisma.job.updateMany).toHaveBeenCalledWith({
          where: { id: 'job-1', status: 'draft' },
          data: expect.objectContaining({
            title: dto.title,
            channel: null,
            startupProvides: null,
            revisionRounds: 1,
          }),
        });
        expect(prisma.jobMilestone.deleteMany).toHaveBeenCalledWith({
          where: { jobId: 'job-1' },
        });
        expect(prisma.jobMilestone.createMany).toHaveBeenCalledWith({
          data: [
            expect.objectContaining({ title: 'Lead list', position: 0, jobId: 'job-1' }),
            expect.objectContaining({
              title: 'Outreach sequences',
              position: 1,
              jobId: 'job-1',
            }),
          ],
        });
        expect(prisma.jobKpi.createMany).toHaveBeenCalledWith({
          data: [expect.objectContaining({ name: 'Views', position: 0, jobId: 'job-1' })],
        });
      });

      it('records no change on a draft, which nobody has read', async () => {
        prisma.job.findUnique.mockResolvedValue(draft);
        await service.update(startup, 'job-1', dto);
        const { data } = prisma.job.updateMany.mock.calls[0][0];
        expect(data).not.toHaveProperty('editedAt');
        expect(data).not.toHaveProperty('datesChangedAt');
      });

      it('refuses a draft that was posted at the same moment', async () => {
        prisma.job.findUnique.mockResolvedValue(draft);
        prisma.job.updateMany.mockResolvedValue({ count: 0 });
        await expect(service.update(startup, 'job-1', dto)).rejects.toBeInstanceOf(
          BadRequestException,
        );
        expect(prisma.jobMilestone.deleteMany).not.toHaveBeenCalled();
      });

      it("refuses another startup's draft", async () => {
        prisma.job.findUnique.mockResolvedValue({ ...draft, startupId: 'startup-2' });
        await expect(service.update(startup, 'job-1', dto)).rejects.toBeInstanceOf(
          NotFoundException,
        );
      });

      it('checks the new content like a job', async () => {
        prisma.job.findUnique.mockResolvedValue(draft);
        await expect(
          service.update(startup, 'job-1', { ...dto, deadline: '2020-01-01' }),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(prisma.job.updateMany).not.toHaveBeenCalled();
      });
    });

    describe('update of a posted job', () => {
      const kpi = {
        name: 'Views',
        targetValue: 1000,
        direction: 'more_is_better' as const,
        unit: 'views',
      };
      /** What the form sends when nothing was touched. */
      const same = { ...dto, revisionRounds: 2, channel: 'TikTok', kpis: [kpi] };
      /** The same job as Prisma reads it. */
      const posted = {
        ...draft,
        status: 'open',
        title: dto.title,
        description: dto.description,
        category: dto.category,
        deliverables: dto.deliverables,
        budget: new Prisma.Decimal('500.0000000'),
        deadline: new Date(dto.deadline),
        revisionRounds: 2,
        channel: 'TikTok',
        contentLanguage: null,
        startupProvides: null,
        milestones: dto.milestones.map((milestone, position) => ({
          ...milestone,
          id: `milestone-${position}`,
          jobId: 'job-1',
          position,
          amount: new Prisma.Decimal(milestone.amount),
          dueDate: new Date(milestone.dueDate),
        })),
        kpis: [
          {
            ...kpi,
            id: 'kpi-1',
            jobId: 'job-1',
            position: 0,
            target: null,
            targetValue: new Prisma.Decimal('1000.0000000'),
          },
        ],
      };
      const [first, second] = dto.milestones;
      const sentData = (): unknown => prisma.job.updateMany.mock.calls[0][0].data;

      beforeEach(() => prisma.job.findUnique.mockResolvedValue(posted));

      it('replaces it while it takes applications, and records when', async () => {
        await service.update(startup, 'job-1', {
          ...same,
          budget: 300,
          milestones: [first],
        });
        expect(prisma.job.updateMany).toHaveBeenCalledWith({
          where: { id: 'job-1', status: 'open' },
          data: expect.objectContaining({ budget: 300, editedAt: expect.any(Date) }),
        });
        // The deadline is the same: only the plan changed.
        expect(sentData()).not.toHaveProperty('datesChangedAt');
        expect(prisma.jobMilestone.deleteMany).toHaveBeenCalledWith({
          where: { jobId: 'job-1' },
        });
        expect(prisma.jobMilestone.createMany).toHaveBeenCalledWith({
          data: [expect.objectContaining({ title: 'Lead list', position: 0 })],
        });
      });

      it('changes nothing, and tells nobody, when the form sends the same job', async () => {
        await service.update(startup, 'job-1', same);
        expect(prisma.job.updateMany).not.toHaveBeenCalled();
        expect(prisma.jobMilestone.deleteMany).not.toHaveBeenCalled();
      });

      it.each([
        ['the title', { title: 'Another title for the job' }],
        ['the description', { description: 'y'.repeat(60) }],
        ['the category', { category: 'growth' as const }],
        ['the deliverables', { deliverables: 'A list of 100 qualified leads' }],
        ['the rounds of changes', { revisionRounds: 0 }],
        ['the channel, left empty', { channel: undefined }],
        ['the language', { contentLanguage: 'Español' }],
        ['what the startup provides', { startupProvides: 'Logo and brand guide' }],
        ['a milestone', { milestones: [{ ...first, title: 'Leads' }, second] }],
        [
          'how the budget is split',
          {
            milestones: [
              { ...first, amount: 250 },
              { ...second, amount: 250 },
            ],
          },
        ],
        ['the KPIs, all removed', { kpis: undefined }],
        ['the target of a KPI', { kpis: [{ ...kpi, targetValue: 2000 }] }],
      ])('records a change of %s', async (_what, change) => {
        await service.update(startup, 'job-1', { ...same, ...change });
        expect(sentData()).toHaveProperty('editedAt', expect.any(Date));
        expect(sentData()).not.toHaveProperty('datesChangedAt');
      });

      it.each([
        ['the deadline', { deadline: futureDate(40) }],
        ['a milestone', { milestones: [{ ...first, dueDate: futureDate(12) }, second] }],
      ])('records a new date for %s as a change of dates only', async (_what, change) => {
        await service.update(startup, 'job-1', { ...same, ...change });
        expect(sentData()).toHaveProperty('datesChangedAt', expect.any(Date));
        expect(sentData()).not.toHaveProperty('editedAt');
      });

      it.each(['in_progress', 'completed', 'closed'])(
        'refuses a job that is %s: the contract rules from then on',
        async (status) => {
          prisma.job.findUnique.mockResolvedValue({ ...posted, status });
          await expect(
            service.update(startup, 'job-1', { ...same, title: 'Another title' }),
          ).rejects.toThrow('sigue recibiendo postulaciones');
          expect(prisma.job.updateMany).not.toHaveBeenCalled();
        },
      );

      it('refuses a job hired at the same moment, and leaves its plan alone', async () => {
        prisma.job.updateMany.mockResolvedValue({ count: 0 });
        await expect(
          service.update(startup, 'job-1', { ...same, title: 'Another title' }),
        ).rejects.toThrow('cambió mientras lo editabas');
        expect(prisma.jobMilestone.deleteMany).not.toHaveBeenCalled();
        expect(prisma.jobKpi.deleteMany).not.toHaveBeenCalled();
      });

      it("answers another startup's job as missing", async () => {
        prisma.job.findUnique.mockResolvedValue({ ...posted, startupId: 'startup-2' });
        await expect(service.update(startup, 'job-1', same)).rejects.toBeInstanceOf(
          NotFoundException,
        );
      });

      it('checks it like a new job: the plan has to add up', async () => {
        await expect(
          service.update(startup, 'job-1', { ...same, budget: 600 }),
        ).rejects.toThrow('Los hitos suman 500 USDC');
        expect(prisma.job.updateMany).not.toHaveBeenCalled();
      });
    });

    describe('publish', () => {
      it('puts the draft on the board, dated now', async () => {
        prisma.job.findUnique.mockResolvedValue(draft);
        await service.publish(startup, 'job-1');
        expect(prisma.job.updateMany).toHaveBeenCalledWith({
          where: { id: 'job-1', status: 'draft' },
          data: { status: 'open', publishedAt: expect.any(Date) },
        });
      });

      it('asks for new dates when the deadline passed while it waited', async () => {
        prisma.job.findUnique.mockResolvedValue({
          ...draft,
          deadline: new Date('2020-01-01'),
        });
        await expect(service.publish(startup, 'job-1')).rejects.toThrow(/ya pasó/);
        expect(prisma.job.updateMany).not.toHaveBeenCalled();
      });

      it('asks for new dates when a milestone is already due', async () => {
        prisma.job.findUnique.mockResolvedValue(draft);
        prisma.jobMilestone.findFirst.mockResolvedValue({ title: 'Video 1' });
        await expect(service.publish(startup, 'job-1')).rejects.toThrow(/Video 1/);
        expect(prisma.job.updateMany).not.toHaveBeenCalled();
      });

      it('refuses a job that is already posted', async () => {
        prisma.job.findUnique.mockResolvedValue({ ...draft, status: 'open' });
        await expect(service.publish(startup, 'job-1')).rejects.toBeInstanceOf(
          BadRequestException,
        );
      });

      it('requires its startup, which the board shows', async () => {
        prisma.job.findUnique.mockResolvedValue({ ...draft, startupProfileId: null });
        await expect(service.publish(startup, 'job-1')).rejects.toThrow(/empresa/);
        expect(prisma.job.updateMany).not.toHaveBeenCalled();
      });

      it("refuses another startup's draft", async () => {
        prisma.job.findUnique.mockResolvedValue({ ...draft, startupId: 'startup-2' });
        await expect(service.publish(startup, 'job-1')).rejects.toBeInstanceOf(
          NotFoundException,
        );
      });
    });

    describe('remove', () => {
      it('deletes a draft', async () => {
        prisma.job.findUnique.mockResolvedValue(draft);
        await expect(service.remove(startup, 'job-1')).resolves.toEqual({
          deleted: true,
        });
        expect(prisma.job.deleteMany).toHaveBeenCalledWith({
          where: { id: 'job-1', status: 'draft' },
        });
      });

      it('refuses a posted job, which is closed instead', async () => {
        prisma.job.findUnique.mockResolvedValue({ ...draft, status: 'open' });
        await expect(service.remove(startup, 'job-1')).rejects.toBeInstanceOf(
          BadRequestException,
        );
        expect(prisma.job.deleteMany).not.toHaveBeenCalled();
      });

      it("refuses another startup's draft", async () => {
        prisma.job.findUnique.mockResolvedValue({ ...draft, startupId: 'startup-2' });
        await expect(service.remove(startup, 'job-1')).rejects.toBeInstanceOf(
          NotFoundException,
        );
      });
    });

    describe('changeDates', () => {
      const M1 = '11111111-1111-4111-8111-111111111111';
      const M2 = '22222222-2222-4222-8222-222222222222';
      const posted = {
        ...draft,
        status: 'open',
        deadline: new Date(futureDate(1)),
        milestones: [
          { id: M1, title: 'Guion', dueDate: new Date(futureDate(-1)) },
          { id: M2, title: 'Video', dueDate: new Date(futureDate(1)) },
        ],
      };
      const dates = {
        deadline: futureDate(20),
        milestones: [
          { id: M1, dueDate: futureDate(7) },
          { id: M2, dueDate: futureDate(20) },
        ],
      };

      it('moves the deadline and every milestone, and dates the change', async () => {
        prisma.job.findUnique.mockResolvedValue(posted);
        await service.changeDates(startup, 'job-1', dates);
        expect(prisma.job.updateMany).toHaveBeenCalledWith({
          where: { id: 'job-1', status: 'open' },
          data: { deadline: new Date(dates.deadline), datesChangedAt: expect.any(Date) },
        });
        expect(prisma.jobMilestone.updateMany).toHaveBeenCalledWith({
          where: { id: M1, jobId: 'job-1' },
          data: { dueDate: new Date(futureDate(7)) },
        });
        expect(prisma.jobMilestone.updateMany).toHaveBeenCalledWith({
          where: { id: M2, jobId: 'job-1' },
          data: { dueDate: new Date(futureDate(20)) },
        });
      });

      it('takes the milestones in any order', async () => {
        prisma.job.findUnique.mockResolvedValue(posted);
        await service.changeDates(startup, 'job-1', {
          ...dates,
          milestones: [...dates.milestones].reverse(),
        });
        expect(prisma.jobMilestone.updateMany).toHaveBeenCalledTimes(2);
      });

      it('changes nothing, and tells nobody, when the dates are the same', async () => {
        const fresh = {
          ...posted,
          deadline: new Date(dates.deadline),
          milestones: [
            { id: M1, title: 'Guion', dueDate: new Date(futureDate(7)) },
            { id: M2, title: 'Video', dueDate: new Date(futureDate(20)) },
          ],
        };
        prisma.job.findUnique.mockResolvedValue(fresh);
        await service.changeDates(startup, 'job-1', dates);
        expect(prisma.job.updateMany).not.toHaveBeenCalled();
        expect(prisma.jobMilestone.updateMany).not.toHaveBeenCalled();
      });

      it.each([
        ['a draft, edited in full instead', 'draft'],
        ['a job with someone hired', 'in_progress'],
        ['a finished job', 'completed'],
        ['a closed job', 'closed'],
      ])('refuses %s', async (_what, status) => {
        prisma.job.findUnique.mockResolvedValue({ ...posted, status });
        await expect(service.changeDates(startup, 'job-1', dates)).rejects.toBeInstanceOf(
          BadRequestException,
        );
        expect(prisma.job.updateMany).not.toHaveBeenCalled();
      });

      it('refuses a job hired at the same moment', async () => {
        prisma.job.findUnique.mockResolvedValue(posted);
        prisma.job.updateMany.mockResolvedValue({ count: 0 });
        await expect(service.changeDates(startup, 'job-1', dates)).rejects.toThrow(
          'sigue recibiendo postulaciones',
        );
        expect(prisma.jobMilestone.updateMany).not.toHaveBeenCalled();
      });

      it("answers another startup's job as missing", async () => {
        prisma.job.findUnique.mockResolvedValue({ ...posted, startupId: 'startup-2' });
        await expect(service.changeDates(startup, 'job-1', dates)).rejects.toBeInstanceOf(
          NotFoundException,
        );
      });

      it('refuses a deadline in the past', async () => {
        prisma.job.findUnique.mockResolvedValue(posted);
        await expect(
          service.changeDates(startup, 'job-1', { ...dates, deadline: futureDate(-1) }),
        ).rejects.toThrow('La fecha límite no puede estar en el pasado');
      });

      it('accepts today', async () => {
        prisma.job.findUnique.mockResolvedValue(posted);
        await service.changeDates(startup, 'job-1', {
          deadline: futureDate(0),
          milestones: [
            { id: M1, dueDate: futureDate(0) },
            { id: M2, dueDate: futureDate(0) },
          ],
        });
        expect(prisma.job.updateMany).toHaveBeenCalled();
      });

      it('refuses a milestone left in the past', async () => {
        prisma.job.findUnique.mockResolvedValue(posted);
        await expect(
          service.changeDates(startup, 'job-1', {
            ...dates,
            milestones: [
              { id: M1, dueDate: futureDate(-1) },
              { id: M2, dueDate: futureDate(20) },
            ],
          }),
        ).rejects.toThrow('La fecha de entrega de "Guion" está en el pasado');
      });

      it('refuses a milestone due after the deadline', async () => {
        prisma.job.findUnique.mockResolvedValue(posted);
        await expect(
          service.changeDates(startup, 'job-1', {
            ...dates,
            milestones: [
              { id: M1, dueDate: futureDate(7) },
              { id: M2, dueDate: futureDate(21) },
            ],
          }),
        ).rejects.toThrow('"Video" es posterior a la fecha límite');
      });

      it.each([
        ['one is missing', [{ id: M1, dueDate: futureDate(7) }]],
        [
          'one is not of this job',
          [
            { id: M1, dueDate: futureDate(7) },
            { id: '33333333-3333-4333-8333-333333333333', dueDate: futureDate(7) },
          ],
        ],
        [
          'one comes twice',
          [
            { id: M1, dueDate: futureDate(7) },
            { id: M1, dueDate: futureDate(8) },
            { id: M2, dueDate: futureDate(9) },
          ],
        ],
      ])('needs a date for every milestone: refuses when %s', async (_why, milestones) => {
        prisma.job.findUnique.mockResolvedValue(posted);
        await expect(
          service.changeDates(startup, 'job-1', { ...dates, milestones }),
        ).rejects.toThrow('Envía una fecha para cada hito del trabajo');
        expect(prisma.job.updateMany).not.toHaveBeenCalled();
      });

      it('takes only calendar dates and milestone ids', async () => {
        const errors = await validate(
          plainToInstance(JobDatesDto, {
            deadline: '2026-12-31T00:00:00Z',
            milestones: [{ id: 'not-an-id', dueDate: '31/12/2026' }],
          }),
        );
        const flat = (list: typeof errors): string[] =>
          list.flatMap((error) => [error.property, ...flat(error.children ?? [])]);
        expect(flat(errors)).toEqual(
          expect.arrayContaining(['deadline', 'id', 'dueDate']),
        );
      });
    });
  });
});
