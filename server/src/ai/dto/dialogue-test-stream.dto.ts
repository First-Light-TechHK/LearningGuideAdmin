import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  ValidateNested,
  IsArray,
} from 'class-validator';
import {
  RUNNING_SOLUTIONS,
  type RunningSolutionInput,
} from '../../common/tutor-running-solution';
import { Type } from 'class-transformer';
import { ChatHistoryItemDto } from './chat-stream.dto';

export class DialogueTestStreamDto {
  @IsOptional()
  @IsString()
  @MaxLength(160)
  conversationId?: string;

  @IsOptional()
  @IsIn(['zh-CN', 'en-GB'])
  locale?: 'zh-CN' | 'en-GB';

  @IsUUID()
  courseId!: string;

  @IsUUID()
  releaseId!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  model!: string;

  @IsBoolean()
  useKnowledge!: boolean;

  @IsIn(RUNNING_SOLUTIONS)
  runningSolution!: RunningSolutionInput;

  @IsIn(['LECTURE', 'SOCRATIC'])
  mode!: 'LECTURE' | 'SOCRATIC';

  @IsString()
  @MinLength(1)
  @MaxLength(8000)
  message!: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ChatHistoryItemDto)
  history?: ChatHistoryItemDto[];
}
