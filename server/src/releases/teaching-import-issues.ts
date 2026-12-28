import { BadRequestException } from '@nestjs/common';

export type TeachingImportIssue = {
  code: string;
  sheet?: string;
  cell?: string;
  reference?: string;
  paragraph?: number;
  field?: string;
  expected?: string;
  actual?: string;
  limit?: number;
};

export class TeachingImportError extends BadRequestException {
  constructor(
    readonly issues: TeachingImportIssue[],
    message = 'TEACHING_SHEET_INVALID',
  ) {
    super({ code: message, message, details: { issues } });
  }
}

export class WorkbookCommitUnconfirmed extends TeachingImportError {
  constructor() {
    super([{ code: 'workbookSaveUnconfirmed' }]);
  }
}
