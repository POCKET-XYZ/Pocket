import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type Job } from '@prisma/client';
import type { AuthUser } from '../../common/types/auth';
import { PrismaService } from '../../prisma/prisma.service';
import { JOB_COMPANY, jobsOfActiveStartup } from '../profiles/active-startup';
import { BrowseJobsDto } from './dto/browse-jobs.dto';
import { CreateJobDto, UpdateJobDto } from './dto/create-job.dto';
import { JobDatesDto } from './dto/job-dates.dto';
import { canSeeDraft } from './drafts';
import { cleanKpis } from './kpis';
import { REPORT_TEMPLATE_INFO } from './report-template-info';

/** Why a company that has not verified its identity cannot publish yet. */
export const IDENTITY_TO_PUBLISH =
  'Para publicar un trabajo, primero verifica tu identidad. Mientras tanto puedes guardarlo como borrador';

/** What the board shows about who posted a job. */
const LISTING_INCLUDE = {
  // The job's own startup; the account's active one stands in for a job whose
  // startup was deleted.
  startupProfile: JOB_COMPANY,
  startup: { select: { startupProfile: JOB_COMPANY } },
  _count: { select: { applications: true } },
  milestones: { orderBy: { position: 'asc' } },
  kpis: { orderBy: { position: 'asc' } },
  reportTemplate: { select: REPORT_TEMPLATE_INFO },
} satisfies Prisma.JobInclude;

type JobWithListing = Prisma.JobGetPayload<{ include: typeof LISTING_INCLUDE }>;

@Injectable()
export class JobsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Post a job, or save it as a draft that only the startup sees. The startup
   * needs a profile, since the board shows who is hiring.
   */
  async create(user: AuthUser, dto: CreateJobDto): Promise<Job> {
    if (user.role !== 'startup') {
      throw new ForbiddenException('Solo las empresas pueden publicar trabajos');
    }
    assertJobFits(dto);
    const startupProfileId = await this.activeStartupId(user);

    const { draft, ...content } = dto;
    if (!draft) await this.assertIdentityChecked(user);
    return await this.prisma.job.create({
      data: {
        ...contentData(content),
        startupId: user.sub,
        // Posted for the startup the account acts as right now.
        startupProfileId,
        status: draft ? 'draft' : 'open',
        publishedAt: draft ? null : new Date(),
        milestones: { create: milestonesData(content) },
        kpis: { create: kpisData(content) },
      },
    });
  }

  /**
   * Replace a job with what the form sends now: a draft, or a posted job that
   * still takes applications. Once someone is hired the contract rules, so the
   * job stays as it was. A posted job records the change, and specialists who
   * applied before see that it is not the one they read.
   */
  async update(user: AuthUser, jobId: string, dto: UpdateJobDto): Promise<Job> {
    const job = await this.prisma.job.findUnique({
      where: { id: jobId },
      include: {
        milestones: { orderBy: { position: 'asc' } },
        kpis: { orderBy: { position: 'asc' } },
      },
    });
    if (!job || job.startupId !== user.sub) {
      throw new NotFoundException('No encontramos el trabajo');
    }
    if (job.status !== 'draft' && job.status !== 'open') {
      throw new BadRequestException(NOT_EDITABLE);
    }
    assertJobFits(dto);

    const posted = job.status === 'open';
    const edited = posted && contentChanged(job, dto);
    const datesMoved = posted && datesChanged(job, dto);
    // The same posted job again changes nothing, and tells applicants nothing.
    if (posted && !edited && !datesMoved) return job;

    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      // Only while still as it was read: not under a publish or a hire sent at
      // the same moment.
      const claimed = await tx.job.updateMany({
        where: { id: jobId, status: job.status },
        data: {
          ...contentData(dto),
          ...(edited ? { editedAt: now } : {}),
          ...(datesMoved ? { datesChangedAt: now } : {}),
        },
      });
      if (claimed.count !== 1) {
        throw new BadRequestException(CHANGED_MEANWHILE);
      }
      await tx.jobMilestone.deleteMany({ where: { jobId } });
      await tx.jobKpi.deleteMany({ where: { jobId } });
      await tx.jobMilestone.createMany({
        data: milestonesData(dto).map((milestone) => ({ ...milestone, jobId })),
      });
      await tx.jobKpi.createMany({
        data: kpisData(dto).map((kpi) => ({ ...kpi, jobId })),
      });
      return tx.job.findUniqueOrThrow({ where: { id: jobId } });
    });
  }

  /**
   * Move the dates of a posted job that still takes applications: its
   * deadline and every milestone's due date, nothing else. Specialists who
   * applied before see that the dates changed after they applied.
   */
  async changeDates(user: AuthUser, jobId: string, dto: JobDatesDto) {
    const job = await this.prisma.job.findUnique({
      where: { id: jobId },
      include: {
        milestones: {
          select: { id: true, title: true, dueDate: true },
          orderBy: { position: 'asc' },
        },
      },
    });
    if (!job || job.startupId !== user.sub) {
      throw new NotFoundException('No encontramos el trabajo');
    }
    if (job.status === 'draft') {
      throw new BadRequestException(
        'Este trabajo es un borrador: cambia sus fechas desde Editar borrador',
      );
    }
    if (job.status !== 'open') {
      throw new BadRequestException(NOT_OPEN_DATES);
    }

    const today = todayUtc();
    if (dto.deadline < today) {
      throw new BadRequestException('La fecha límite no puede estar en el pasado');
    }
    // A date for every milestone of the job, once each.
    const dueDates = new Map(dto.milestones.map((each) => [each.id, each.dueDate]));
    if (
      dueDates.size !== dto.milestones.length ||
      dueDates.size !== job.milestones.length ||
      job.milestones.some((milestone) => !dueDates.has(milestone.id))
    ) {
      throw new BadRequestException('Envía una fecha para cada hito del trabajo');
    }
    const dueDateOf = (id: string) => dueDates.get(id) as string;
    for (const milestone of job.milestones) {
      if (dueDateOf(milestone.id) < today) {
        throw new BadRequestException(
          `La fecha de entrega de "${milestone.title}" está en el pasado`,
        );
      }
      if (dueDateOf(milestone.id) > dto.deadline) {
        throw new BadRequestException(
          `La fecha de entrega de "${milestone.title}" es posterior a la fecha límite del trabajo (${dto.deadline})`,
        );
      }
    }

    const moved =
      isoDate(job.deadline) !== dto.deadline ||
      job.milestones.some((milestone) => isoDate(milestone.dueDate) !== dueDateOf(milestone.id));
    // The same dates again change nothing, and tell applicants nothing.
    if (!moved) return this.detail(jobId, user);

    await this.prisma.$transaction(async (tx) => {
      // Only while still open: not under a hire sent at the same moment.
      const claimed = await tx.job.updateMany({
        where: { id: jobId, status: 'open' },
        data: { deadline: new Date(dto.deadline), datesChangedAt: new Date() },
      });
      if (claimed.count !== 1) {
        throw new BadRequestException(NOT_OPEN_DATES);
      }
      for (const milestone of job.milestones) {
        await tx.jobMilestone.updateMany({
          where: { id: milestone.id, jobId },
          data: { dueDate: new Date(dueDateOf(milestone.id)) },
        });
      }
    });
    return this.detail(jobId, user);
  }

  /**
   * Post a draft to the board. Its dates are checked again, since a draft can
   * wait for days: a date that has passed has to be changed first.
   */
  async publish(user: AuthUser, jobId: string): Promise<Job> {
    const job = await this.ownedJob(user, jobId);
    if (job.status !== 'draft') {
      throw new BadRequestException(ALREADY_POSTED);
    }
    // The board shows who hires: the draft's startup must still be there.
    if (!job.startupProfileId) {
      throw new BadRequestException(
        'La empresa de este borrador ya no está en Pocket. Publica el trabajo desde otra de tus empresas',
      );
    }
    const today = todayUtc();
    if (isoDate(job.deadline) < today) {
      throw new BadRequestException(
        'La fecha límite de este borrador ya pasó. Edítalo y elige fechas nuevas antes de publicarlo.',
      );
    }
    const late = await this.prisma.jobMilestone.findFirst({
      where: { jobId, dueDate: { lt: new Date(today) } },
      orderBy: { position: 'asc' },
      select: { title: true },
    });
    if (late) {
      throw new BadRequestException(
        `La fecha de entrega de "${late.title}" ya pasó. Edita el borrador y elige fechas nuevas antes de publicarlo.`,
      );
    }

    const published = await this.prisma.job.updateMany({
      where: { id: jobId, status: 'draft' },
      data: { status: 'open', publishedAt: new Date() },
    });
    if (published.count !== 1) {
      throw new BadRequestException(ALREADY_POSTED);
    }
    return this.prisma.job.findUniqueOrThrow({ where: { id: jobId } });
  }

  /** Delete a draft. A posted job is closed instead, so its history stays. */
  async remove(user: AuthUser, jobId: string): Promise<{ deleted: true }> {
    const job = await this.ownedJob(user, jobId);
    if (job.status !== 'draft') {
      throw new BadRequestException(NOT_A_DRAFT_DELETE);
    }
    const deleted = await this.prisma.job.deleteMany({
      where: { id: jobId, status: 'draft' },
    });
    if (deleted.count !== 1) {
      throw new BadRequestException(NOT_A_DRAFT_DELETE);
    }
    return { deleted: true };
  }

  /** Public board of open jobs, newest first. */
  async board(query: BrowseJobsDto) {
    const limit = query.limit ?? 20;
    const offset = query.offset ?? 0;
    const search = query.search?.trim();

    const where: Prisma.JobWhereInput = {
      status: 'open',
      ...(query.category ? { category: query.category } : {}),
      ...(query.startupId ? ofStartupPage(query.startupId) : {}),
      ...(search
        ? {
            OR: [
              { title: { contains: search, mode: 'insensitive' } },
              { description: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [jobs, total] = await this.prisma.$transaction([
      this.prisma.job.findMany({
        where,
        include: LISTING_INCLUDE,
        // A job posted by a version from before drafts has no date: it goes last.
        orderBy: [
          { publishedAt: { sort: 'desc', nulls: 'last' } },
          { createdAt: 'desc' },
        ],
        take: limit,
        skip: offset,
      }),
      this.prisma.job.count({ where }),
    ]);

    return { items: jobs.map(toListing), total, limit, offset };
  }

  /** Every job the signed-in account posted for its active startup, newest first. */
  async mine(user: AuthUser) {
    const jobs = await this.prisma.job.findMany({
      where: jobsOfActiveStartup(user.sub),
      include: {
        ...LISTING_INCLUDE,
        applications: { where: { status: 'submitted' }, select: { id: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    return jobs.map(({ applications, ...job }) => ({
      ...toListing(job),
      submittedApplications: applications.length,
    }));
  }

  /**
   * Public detail of a job. A draft exists only for its startup and managers:
   * anyone else gets the same answer as for a job that does not exist.
   */
  async detail(jobId: string, user?: AuthUser) {
    const job = await this.prisma.job.findUnique({
      where: { id: jobId },
      include: LISTING_INCLUDE,
    });
    if (!job || (job.status === 'draft' && !canSeeDraft(user, job.startupId))) {
      throw new NotFoundException('No encontramos el trabajo');
    }
    return toListing(job);
  }

  /**
   * Close an open job before anyone is hired. Applications still waiting are
   * rejected, so no specialist is left hanging.
   */
  async close(user: AuthUser, jobId: string): Promise<Job> {
    const job = await this.ownedJob(user, jobId);
    if (job.status !== 'open') {
      throw new BadRequestException('Solo se puede cerrar un trabajo abierto');
    }

    return this.prisma.$transaction(async (tx) => {
      // Only while still open: not under an offer sent at the same moment.
      const claimed = await tx.job.updateMany({
        where: { id: jobId, status: 'open' },
        data: { status: 'closed' },
      });
      if (claimed.count !== 1) {
        throw new BadRequestException('Solo se puede cerrar un trabajo abierto');
      }
      await tx.application.updateMany({
        where: { jobId, status: 'submitted' },
        data: { status: 'rejected', decidedAt: new Date() },
      });
      return tx.job.findUniqueOrThrow({ where: { id: jobId } });
    });
  }

  /**
   * Publishing a job takes the identity check; preparing one does not, so a
   * company can write its job (and save it as a draft) before verifying.
   */
  private async assertIdentityChecked(user: AuthUser): Promise<void> {
    const account = await this.prisma.user.findUnique({
      where: { id: user.sub },
      select: { verificationStatus: true },
    });
    if (account?.verificationStatus !== 'approved') {
      throw new ForbiddenException(IDENTITY_TO_PUBLISH);
    }
  }

  /** The startup the account acts as; a job needs one, since the board shows who hires. */
  private async activeStartupId(user: AuthUser): Promise<string> {
    const account = await this.prisma.user.findUnique({
      where: { id: user.sub },
      select: { activeStartupId: true },
    });
    if (!account?.activeStartupId) {
      throw new BadRequestException(
        'Completa tu perfil de empresa antes de publicar un trabajo',
      );
    }
    return account.activeStartupId;
  }

  /**
   * A job the signed-in startup owns. Another startup's job is answered as
   * missing, so an id says nothing about what exists or whose it is.
   */
  async ownedJob(user: AuthUser, jobId: string): Promise<Job> {
    const job = await this.prisma.job.findUnique({ where: { id: jobId } });
    if (!job || job.startupId !== user.sub) {
      throw new NotFoundException('No encontramos el trabajo');
    }
    return job;
  }
}

/**
 * The jobs a startup's public page lists. The page goes by the startup's own
 * id; links from before an account could own several startups name the
 * account, and list its active startup's jobs.
 */
function ofStartupPage(id: string): Prisma.JobWhereInput {
  return {
    OR: [
      { startupProfileId: id },
      { startupId: id, startupProfile: { activeFor: { some: { id } } } },
    ],
  };
}

function toListing({ startup, startupProfile, _count, ...job }: JobWithListing) {
  return {
    ...job,
    startup: startupProfile ?? startup.startupProfile,
    applicationCount: _count.applications,
  };
}

const NOT_EDITABLE =
  'Solo se puede editar un trabajo que sigue recibiendo postulaciones. Si ya contrataste a alguien, los cambios se hacen en el contrato.';
const CHANGED_MEANWHILE =
  'El trabajo cambió mientras lo editabas. Actualiza la página e inténtalo de nuevo';
const NOT_OPEN_DATES =
  'Solo se pueden cambiar las fechas de un trabajo que sigue recibiendo postulaciones';
const NOT_A_DRAFT_DELETE =
  'Solo se puede eliminar un borrador. Un trabajo publicado se cierra.';
const ALREADY_POSTED = 'Este trabajo ya está publicado';

/** The job's own fields as stored, with what the form left empty cleared. */
function contentData(dto: UpdateJobDto) {
  return {
    title: dto.title,
    description: dto.description,
    category: dto.category,
    deliverables: dto.deliverables,
    budget: dto.budget,
    deadline: new Date(dto.deadline),
    revisionRounds: dto.revisionRounds ?? 1,
    channel: dto.channel ?? null,
    contentLanguage: dto.contentLanguage ?? null,
    startupProvides: dto.startupProvides ?? null,
  };
}

function milestonesData(dto: UpdateJobDto) {
  return dto.milestones.map((milestone, position) => ({
    ...milestone,
    position,
    dueDate: new Date(milestone.dueDate),
  }));
}

/** The cleaned KPIs, in place of the raw list from the form. */
function kpisData(dto: UpdateJobDto) {
  return cleanKpis(dto.kpis).map((kpi, position) => ({ ...kpi, position }));
}

type JobWithPlan = Prisma.JobGetPayload<{ include: { milestones: true; kpis: true } }>;

/** Whether the form changes anything of a posted job besides its dates. */
function contentChanged(job: JobWithPlan, dto: UpdateJobDto): boolean {
  const sent = {
    ...contentData(dto),
    milestones: milestonesData(dto),
    kpis: kpisData(dto),
  };
  return contentKey(job) !== contentKey(sent);
}

/**
 * Whether the form moves a date the posted job shows. With milestones added or
 * removed, their dates are not compared: that is already a change of content.
 */
function datesChanged(job: JobWithPlan, dto: UpdateJobDto): boolean {
  return (
    isoDate(job.deadline) !== dto.deadline ||
    (job.milestones.length === dto.milestones.length &&
      job.milestones.some(
        (milestone, index) =>
          isoDate(milestone.dueDate) !== dto.milestones[index].dueDate,
      ))
  );
}

/** What a job says besides its dates, as stored or as the form sends it. */
type JobContent = Omit<ReturnType<typeof contentData>, 'budget' | 'deadline'> & {
  budget: Prisma.Decimal.Value;
  milestones: {
    title: string;
    description: string;
    acceptanceCriteria: string;
    amount: Prisma.Decimal.Value;
  }[];
  kpis: {
    name: string;
    targetValue?: Prisma.Decimal.Value | null;
    direction?: string | null;
    target?: string | null;
    unit?: string | null;
  }[];
};

/** The content as one text, the same for the stored and the sent version of it. */
function contentKey(job: JobContent): string {
  const number = (value: Prisma.Decimal.Value) => new Prisma.Decimal(value).toString();
  return JSON.stringify([
    job.title,
    job.description,
    job.category,
    job.deliverables,
    number(job.budget),
    job.revisionRounds,
    job.channel,
    job.contentLanguage,
    job.startupProvides,
    job.milestones.map((each) => [
      each.title,
      each.description,
      each.acceptanceCriteria,
      number(each.amount),
    ]),
    job.kpis.map((each) => [
      each.name,
      each.targetValue == null ? null : number(each.targetValue),
      each.direction ?? null,
      each.target ?? null,
      each.unit ?? null,
    ]),
  ]);
}

/** Today's date in UTC as YYYY-MM-DD, comparable with a deadline string. */
function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function isoDate(value: Date): string {
  return value.toISOString().slice(0, 10);
}

/** What a job has to meet to be saved, as a draft or posted. */
function assertJobFits(dto: UpdateJobDto): void {
  if (dto.deadline < todayUtc()) {
    throw new BadRequestException('La fecha límite no puede estar en el pasado');
  }
  assertMilestonesMatch(dto);
  cleanKpis(dto.kpis);
}

/**
 * The milestones are the payment plan: together they are the budget, and none
 * of them can be due after the job itself.
 */
function assertMilestonesMatch(dto: UpdateJobDto): void {
  const total = dto.milestones.reduce(
    (sum, milestone) => sum.plus(milestone.amount),
    new Prisma.Decimal(0),
  );
  if (!total.equals(dto.budget)) {
    throw new BadRequestException(
      `Los hitos suman ${total.toString()} USDC, pero el presupuesto es ${dto.budget} USDC`,
    );
  }
  const late = dto.milestones.find((milestone) => milestone.dueDate > dto.deadline);
  if (late) {
    throw new BadRequestException(
      `La fecha de entrega de "${late.title}" es posterior a la fecha límite del trabajo (${dto.deadline})`,
    );
  }
  const past = dto.milestones.find((milestone) => milestone.dueDate < todayUtc());
  if (past) {
    throw new BadRequestException(
      `La fecha de entrega de "${past.title}" está en el pasado`,
    );
  }
}
