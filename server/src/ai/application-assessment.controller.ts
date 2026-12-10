import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { parseTutorCourseRef } from '../ks/contract/knowledge-client';
import { ApplicationAssessmentDto } from './dto/application-assessment.dto';
import { ApplicationAssessmentService } from './application-assessment.service';

@Controller('user/ai')
export class ApplicationAssessmentController {
  constructor(private readonly assessments: ApplicationAssessmentService) {}

  @Get('application-assessment/release/:externalCourseId')
  currentRelease(
    @Param('externalCourseId') externalCourseId: string,
    @Headers('x-request-id') requestId?: string,
    @Query() query?: Record<string, unknown>,
  ) {
    return this.assessments.currentRelease(
      externalCourseId,
      requestId,
      parseTutorCourseRef(
        query?.source,
        query?.courseKey,
        query?.knowledgeCourseId,
      ),
    );
  }

  @Post('application-assessment')
  evaluate(
    @Body() input: ApplicationAssessmentDto,
    @Headers('x-request-id') requestId?: string,
    @Query() query?: Record<string, unknown>,
  ) {
    return this.assessments.evaluate(
      input,
      requestId,
      parseTutorCourseRef(
        query?.source,
        query?.courseKey,
        query?.knowledgeCourseId,
      ),
    );
  }
}
