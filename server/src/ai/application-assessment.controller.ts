import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { parseTutorCourseRef } from '../ks/contract/knowledge-client';
import {
  AssessmentStepDto,
  ApplicationAssessmentDto,
  ApplicationTutorDto,
} from './dto/application-assessment.dto';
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

  @Post('application-assessment/step')
  step(
    @Body() input: AssessmentStepDto,
    @Headers('x-request-id') requestId?: string,
    @Query() query?: Record<string, unknown>,
  ) {
    return this.assessments.step(
      input,
      requestId,
      parseTutorCourseRef(
        query?.source,
        query?.courseKey,
        query?.knowledgeCourseId,
      ),
    );
  }

  @Post('application-assessment/tutor')
  tutor(
    @Body() input: ApplicationTutorDto,
    @Query() query?: Record<string, unknown>,
  ) {
    return this.assessments.tutor(
      input,
      parseTutorCourseRef(
        query?.source,
        query?.courseKey,
        query?.knowledgeCourseId,
      ),
    );
  }

  @Post('application-assessment/tutor/stream')
  async tutorStream(
    @Body() input: ApplicationTutorDto,
    @Res() res: Response,
    @Query() query?: Record<string, unknown>,
  ) {
    const ref = parseTutorCourseRef(
      query?.source,
      query?.courseKey,
      query?.knowledgeCourseId,
    );
    const write = (event: object) => {
      if (res.destroyed) return;
      if (!res.headersSent) {
        res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store, no-transform');
        res.setHeader('X-Accel-Buffering', 'no');
      }
      res.write(JSON.stringify(event) + '\n');
    };
    try {
      const data = await this.assessments.tutor(input, ref, (delta) =>
        write({ delta }),
      );
      write({ done: true, data });
    } catch (error) {
      if (!res.headersSent) throw error;
      write({ error: 'TUTOR_UNAVAILABLE' });
    }
    res.end();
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
