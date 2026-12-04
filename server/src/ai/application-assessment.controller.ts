import { Body, Controller, Get, Headers, Param, Post } from '@nestjs/common';
import { ApplicationAssessmentDto } from './dto/application-assessment.dto';
import { ApplicationAssessmentService } from './application-assessment.service';

@Controller('user/ai')
export class ApplicationAssessmentController {
  constructor(private readonly assessments: ApplicationAssessmentService) {}

  @Get('application-assessment/release/:externalCourseId')
  currentRelease(
    @Param('externalCourseId') externalCourseId: string,
    @Headers('x-request-id') requestId?: string,
  ) {
    return this.assessments.currentRelease(externalCourseId, requestId);
  }

  @Post('application-assessment')
  evaluate(
    @Body() input: ApplicationAssessmentDto,
    @Headers('x-request-id') requestId?: string,
  ) {
    return this.assessments.evaluate(input, requestId);
  }
}
