import {
  IsIn,
  IsInt,
  Min,
  Max,
  ArrayMaxSize,
  IsObject,
  IsArray,
  IsOptional,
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
  courseVersionId?: string;
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  lessonId?: string;
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  applicationQuestionId?: string;
  @ValidateIf((_object, value) => value !== undefined)
  @Matches(/^[A-Za-z0-9_-]{1,100}$/)
  assessmentId?: string;
  @ValidateIf((_object, value) => value !== undefined)
  @Matches(/^[a-f0-9]{64}$/)
  bindingId?: string;
  @ValidateIf(
    (o: ApplicationAssessmentDto, value) =>
      value !== undefined && !(value === null && o.courseVersionId),
  )
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  releaseId?: string | null;
  @ValidateIf((_object, value) => value !== undefined)
  @IsIn(['Science', 'Chinese Humanities', 'European Humanities'])
  discipline?: 'Science' | 'Chinese Humanities' | 'European Humanities';
  @ValidateIf((_object, value) => value !== undefined)
  @IsIn(['application_feedback.v3', 'application_feedback.v4'])
  feedbackVersion?: 'application_feedback.v3' | 'application_feedback.v4';
  @IsOptional() @IsIn(['teaching.v1']) teachingVersion?: 'teaching.v1';
  @IsOptional() @IsString() @MaxLength(64) contentLanguage?: string;
}

export class AssessmentStepDto extends ApplicationAssessmentDto {
  @IsUUID('4') attemptId!: string;
  @IsInt() @Min(0) @Max(4) attempt!: number;
  @IsArray() @ArrayMaxSize(100) accepted!: unknown[];
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(110)
  @Matches(/^[a-zA-Z0-9._-]{1,80}$/, { each: true })
  issues?: string[];
  @IsOptional() @IsString() @MaxLength(2000) reviewReason?: string;
}

export class ApplicationTutorDto extends ApplicationAssessmentDto {
  @IsOptional() @IsIn(['zh-CN', 'en-GB']) uiLocale?: 'zh-CN' | 'en-GB';
  @IsOptional() @IsIn(['socratic.v2']) dialogueVersion?: 'socratic.v2';
  @IsOptional() @IsString() @MaxLength(16000) coursewareContext?: string;
  @IsOptional() @IsObject() teaching?: Record<string, unknown>;
  @IsOptional()
  @IsObject()
  assessment?: import('../../contracts/application-assessment').ApplicationFeedback;
  @IsString() @MaxLength(4000) message!: string;
  @IsOptional()
  @IsObject()
  state?: import('../tutor/application-dialogue').ApplicationDialogueState;
  @IsOptional() @IsString() @MaxLength(16000) regenerate?: string;
  @IsOptional() @IsString() @MaxLength(2000) previousDifficulty?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) seen?: string[];
}
