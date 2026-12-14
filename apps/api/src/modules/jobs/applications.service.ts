import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type Application } from '@prisma/client';
import type { AuthUser } from '../../common/types/auth';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { TRACK_RECORD_INCLUDE, trackRecordSummaryOf } from '../contracts/track-record';
import { IDENTITY_SELECT, identityVerified } from '../users/identity';
import { ApplyDto } from './dto/apply.dto';
import { JobsService } from './jobs.service';

@Injectable()
export class ApplicationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jobs: JobsService,
    private readonly notifications: NotificationsService,
  ) {}

  /**
   * Apply to an open job, once. The specialist needs a profile, since it is
   * what the startup looks at when choosing.
   */
  async apply(user: AuthUser, jobId: string, dto: ApplyDto): Promise<Application> {
    if (user.role !== 'specialist') {
      throw new ForbiddenException('Solo los expertos pueden postularse a trabajos');
    }
    const job = await this.prisma.job.findUnique({
      where: { id: jobId },
      select: { status: true, title: true, startupId: true },
    });
    // A draft does not exist for a specialist.
    if (!job || job.status === 'draft') {
      throw new NotFoundException('No encontramos el trabajo');
    }
    // An account that is a startup and a specialist cannot hire itself.
    if (job.startupId === user.sub) {
      throw new BadRequestException('No puedes postularte a un trabajo que publicaste tú');
    }
    if (job.status !== 'open') {
      throw new BadRequestException('Este trabajo ya no recibe postulaciones');
    }
    const profile = await this.prisma.specialistProfile.findUnique({
      where: { userId: user.sub },
      select: { id: true },
    });
    if (!profile) {
      throw new BadRequestException('Completa tu perfil de experto antes de postularte');
    }

    try {
      const application = await this.prisma.application.create({
        data: { ...dto, jobId, specialistId: user.sub },
      });
      this.notifications.notifyUsers([job.startupId], {
        type: 'application_received',
        jobId,
        jobTitle: job.title,
      });
      return application;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('Ya te postulaste a este trabajo');
      }
      throw error;
    }
  }

  /** Applicants to one of the startup's jobs, oldest first. */
  async forJob(user: AuthUser, jobId: string) {
    await this.jobs.ownedJob(user, jobId);
    const applications = await this.prisma.application.findMany({
      where: { jobId },
      orderBy: { createdAt: 'asc' },
      include: {
        specialist: {
          select: {
            specialistProfile: {
              select: { displayName: true, headline: true, avatarUrl: true },
            },
            ...IDENTITY_SELECT,
          },
        },
        // The terms sent to this applicant, to go from the job to its contract.
        contract: { select: { id: true, status: true } },
      },
    });
    // All at once, so the list does not take one query per applicant.
    const finished = await this.prisma.contract.findMany({
      where: {
        specialistId: { in: applications.map((each) => each.specialistId) },
        status: 'completed',
      },
      include: TRACK_RECORD_INCLUDE,
    });
    const now = new Date();
    return applications.map(({ specialist, ...application }) => ({
      ...application,
      specialist: specialist.specialistProfile,
      identityVerified: identityVerified(specialist),
      trackRecord: trackRecordSummaryOf(
        finished.filter((each) => each.specialistId === application.specialistId),
        now,
      ),
    }));
  }

  /** The signed-in specialist's applications, newest first. */
  mine(user: AuthUser) {
    return this.prisma.application.findMany({
      where: { specialistId: user.sub },
      orderBy: { createdAt: 'desc' },
      include: {
        job: {
          select: {
            id: true,
            title: true,
            category: true,
            budget: true,
            deadline: true,
            status: true,
            // An application sent before this date was sent to other dates.
            datesChangedAt: true,
            // And one sent before this date, to another version of the job.
            editedAt: true,
          },
        },
        contract: { select: { id: true, status: true } },
      },
    });
  }

  /** Withdraw an application the startup has not decided on yet. */
  async withdraw(user: AuthUser, applicationId: string): Promise<Application> {
    const application = await this.prisma.application.findUnique({
      where: { id: applicationId },
    });
    // Someone else's application is answered as missing.
    if (!application || application.specialistId !== user.sub) {
      throw new NotFoundException('No encontramos la postulación');
    }
    if (application.status !== 'submitted') {
      throw new BadRequestException(
        'Solo puedes retirar una postulación que todavía está en espera',
      );
    }

    // Only while still waiting: not after an offer claimed it meanwhile.
    const claimed = await this.prisma.application.updateMany({
      where: { id: applicationId, status: 'submitted' },
      data: { status: 'withdrawn', decidedAt: new Date() },
    });
    if (claimed.count !== 1) {
      throw new BadRequestException(
        'Solo puedes retirar una postulación que todavía está en espera',
      );
    }
    return this.prisma.application.findUniqueOrThrow({ where: { id: applicationId } });
  }
}
