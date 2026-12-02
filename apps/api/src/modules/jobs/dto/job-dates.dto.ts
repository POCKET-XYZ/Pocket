import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsDateString,
  IsUUID,
  Matches,
  ValidateNested,
} from 'class-validator';

const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A milestone of a posted job, with its new due date. */
export class MilestoneDateDto {
  @ApiProperty({ description: 'The milestone, as the job lists it' })
  @IsUUID()
  id: string;

  @ApiProperty({ example: '2026-12-20' })
  @Matches(CALENDAR_DATE, {
    message: 'dueDate debe ser una fecha con el formato AAAA-MM-DD',
  })
  @IsDateString({ strict: true })
  dueDate: string;
}

/**
 * New dates for a posted job: its deadline and every milestone's due date.
 * Nothing else of a posted job changes.
 */
export class JobDatesDto {
  @ApiProperty({ example: '2026-12-31' })
  @Matches(CALENDAR_DATE, {
    message: 'deadline debe ser una fecha con el formato AAAA-MM-DD',
  })
  @IsDateString({ strict: true })
  deadline: string;

  @ApiProperty({ type: [MilestoneDateDto] })
  @IsArray()
  @ArrayMaxSize(5)
  @ValidateNested({ each: true })
  @Type(() => MilestoneDateDto)
  milestones: MilestoneDateDto[];
}
