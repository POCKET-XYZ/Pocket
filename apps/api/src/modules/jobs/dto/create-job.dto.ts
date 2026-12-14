import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { KpiDirection, ServiceCategory } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

/** A milestone of the payment plan the startup posts with the job. */
export class JobMilestoneDto {
  @ApiProperty({ example: 'Video 1' })
  @IsString()
  @Length(3, 120)
  title: string;

  @ApiProperty({ description: 'What has to be delivered' })
  @IsString()
  @Length(10, 2000)
  description: string;

  @ApiProperty({
    description: 'What it has to meet for the startup to approve it',
    example: 'Vertical, around 60 seconds, with subtitles and the brand logo',
  })
  @IsString()
  @Length(10, 2000)
  acceptanceCriteria: string;

  // At least 1, like a contract's: with less, nobody could be hired for the job.
  @ApiProperty({ description: 'Part of the budget this milestone pays', example: 150 })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 7 })
  @Min(1)
  @Max(1_000_000)
  amount: number;

  @ApiProperty({ example: '2026-10-15' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'dueDate debe ser una fecha con el formato AAAA-MM-DD',
  })
  @IsDateString({ strict: true })
  dueDate: string;
}

/** The most KPIs a job can be measured on. */
export const MAX_JOB_KPIS = 10;

/**
 * Something the work will be measured on, e.g. "Qualified leads", target 100,
 * more is better. Without a target it is only tracked.
 */
export class JobKpiDto {
  @ApiProperty({ example: 'Qualified leads' })
  @IsString()
  @Length(2, 80)
  name: string;

  @ApiPropertyOptional({
    description: 'A number to meet. Comes with direction',
    example: 100,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 7 })
  @Min(0)
  @Max(1_000_000_000_000)
  targetValue?: number;

  @ApiPropertyOptional({
    enum: KpiDirection,
    description: 'Which way is better. Comes with targetValue',
  })
  @IsOptional()
  @IsEnum(KpiDirection)
  direction?: KpiDirection;

  @ApiPropertyOptional({
    description: 'Free text, from before targets were numbers',
    example: '50 per month',
  })
  @IsOptional()
  @IsString()
  @Length(1, 80)
  target?: string;

  @ApiPropertyOptional({ example: 'leads' })
  @IsOptional()
  @IsString()
  @Length(1, 30)
  unit?: string;
}

/** What a startup fills in to post a job. Budget is in USDC. */
export class CreateJobDto {
  @ApiProperty({ example: 'Outbound campaign for our B2B wallet' })
  @IsString()
  @Length(10, 120)
  title: string;

  @ApiProperty({ description: 'Scope of the work' })
  @IsString()
  @Length(50, 5000)
  description: string;

  @ApiProperty({ enum: ServiceCategory })
  @IsEnum(ServiceCategory)
  category: ServiceCategory;

  @ApiProperty({ description: 'What the startup expects to receive at the end' })
  @IsString()
  @Length(10, 2000)
  deliverables: string;

  @ApiProperty({ description: 'Budget in USDC', example: 500 })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 7 })
  @Min(1)
  @Max(1_000_000)
  budget: number;

  @ApiProperty({
    description: 'Calendar date the work is needed by',
    example: '2026-10-31',
  })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'La fecha límite debe tener el formato AAAA-MM-DD',
  })
  @IsDateString({ strict: true })
  deadline: string;

  @ApiPropertyOptional({
    description: 'Rounds of changes the price includes',
    default: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10)
  revisionRounds?: number;

  @ApiPropertyOptional({
    description: 'Where the work is published or used',
    example: 'TikTok and Reels',
  })
  @IsOptional()
  @IsString()
  @Length(2, 120)
  channel?: string;

  @ApiPropertyOptional({
    description: 'Language of the content itself',
    example: 'Spanish',
  })
  @IsOptional()
  @IsString()
  @Length(2, 60)
  contentLanguage?: string;

  @ApiPropertyOptional({
    description: 'What the startup hands over',
    example: 'Logo, brand guide and access to the app',
  })
  @IsOptional()
  @IsString()
  @Length(5, 2000)
  startupProvides?: string;

  @ApiProperty({
    type: [JobMilestoneDto],
    description: 'The payment plan: 1 to 5 milestones that add up to the budget',
  })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(5)
  @ValidateNested({ each: true })
  @Type(() => JobMilestoneDto)
  milestones: JobMilestoneDto[];

  @ApiPropertyOptional({
    type: [JobKpiDto],
    description: `What the work will be measured on, up to ${MAX_JOB_KPIS}. Each delivery reports a result for every one`,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_JOB_KPIS)
  @ValidateNested({ each: true })
  @Type(() => JobKpiDto)
  kpis?: JobKpiDto[];

  @ApiPropertyOptional({
    description:
      'Save it as a draft that only the startup sees, to post later with POST /jobs/:id/publish',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  draft?: boolean;
}

/** PUT /jobs/:id: everything the job holds, replaced at once. */
export class UpdateJobDto extends OmitType(CreateJobDto, ['draft'] as const) {}
