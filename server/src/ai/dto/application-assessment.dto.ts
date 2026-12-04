import {
  IsIn,
  IsString,
  ValidateIf,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import type { ApplicationAssessmentRequest } from '../../contracts/application-assessment';

export class ApplicationAssessmentDto implements ApplicationAssessmentRequest {
  @IsString() @MinLength(1) @MaxLength(100) externalCourseId!: string;
  @IsString() @MinLength(1) @MaxLength(16000) question!: string;
  @IsString()
  @MinLength(1)
  // Match the Portal counter, which uses JavaScript string.length.
  @Matches(/^(?![\s\S]{4001})/, {
    message: 'answer must be no longer than 4000 characters',
  })
  answer!: string;
  @IsIn(['en-GB', 'zh-CN']) locale!: 'en-GB' | 'zh-CN';
  @IsString() @MinLength(1) @MaxLength(100) userId!: string;
  @IsUUID('4') evaluationId!: string;
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  releaseId?: string;
}
