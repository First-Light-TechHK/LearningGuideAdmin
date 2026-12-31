/**
 * 课程包契约（Package Spec v1）——见 docs/Course_Module_Import_Export_Design.md §4/§16。
 * 导入/导出、manifest 校验、v2 编辑器共用这些类型。
 */

export type PackageLanguage = 'en-GB' | 'zh-CN' | (string & {});

export type ExhibitType = 'IMAGE' | 'VIDEO' | 'MODEL3D';
export type ReadingType = 'BOOK' | 'ARTICLE' | 'PAPER' | 'OTHER';
export type LearningMode = 'VIDEO_ONLY' | 'TEXT_ONLY' | 'VIDEO_AND_TEXT';
export type TrialRowStatus = 'READY' | 'RE_CONFIRM' | 'LOCKED';

export interface PackageVideoLearningPoint {
  code: string;
  timeSeconds: number;
  title: string;
}

export interface PackageTextLearningPoint {
  code: string;
  heading: string;
  level?: number;
}

export interface PackageExhibitTrigger {
  endTimeSeconds?: number | null;
  timeSeconds: number;
  exhibitRef: string;
}

export interface PackageVideo {
  file: string;
  durationSeconds?: number;
  learningPoints: PackageVideoLearningPoint[];
  exhibitTriggers?: PackageExhibitTrigger[];
}

export interface PackageText {
  html: string;
  learningPoints: PackageTextLearningPoint[];
}

export interface PackageVideoSegment {
  id: string;
  file: string;
  durationSeconds?: number;
}

export interface PackageLessonLocalization {
  title: string;
  description?: string;
  video?: PackageVideo | null;
  videoSegments?: PackageVideoSegment[];
  videoLearningPoints?: Array<PackageVideoLearningPoint & { segmentId: string }>;
  videoExhibitTriggers?: Array<PackageExhibitTrigger & { segmentId: string }>;
  text?: PackageText | null;
}

export interface PackageExhibit {
  code: string;
  type: ExhibitType;
  file?: string;
  thumbnail?: string;
  source?: string;
  localized: Record<string, { title: string; description?: string }>;
}

export interface PackageReading {
  type: ReadingType;
  title: string;
  author?: string;
  why?: string;
}

export interface PackageKnowledgeQuestion {
  code: string;
  question: string;
  referenceAnswer?: string;
}

export interface PackageLesson {
  code: string;
  order: number;
  localized: Record<string, PackageLessonLocalization>;
  exhibits?: PackageExhibit[];
  recommendedReading?: Record<string, PackageReading[]>;
  understandingByLanguage?: Record<string, Pick<PackageLesson, 'knowledgeTest' | 'applicationTest'>>;
  knowledgeTest?: { enabled: boolean; questions: PackageKnowledgeQuestion[] };
  applicationTest?: {
    questions?: Array<{
      id: string;
      question: string;
      referenceAnswer: string;
      assessmentCriteria?: string;
      gradingPolicy?: 'per-question-v1';
    }>;
    enabled: boolean;
    scenario: string;
    referenceAnswer?: string;
    assessmentCriteria?: string | null;
  };
}

export interface PackageCourseLocalization {
  title: string;
  licensor?: string;
  professorName?: string | null;
  shortDescription?: string;
  overview?: string;
  whatYouLearn?: string[];
  provides?: unknown[];
}

export interface PackageTrial {
  enabled: boolean;
  lessons: {
    lessonRef: string;
    videoCutoffSeconds?: number | null;
    textCutoffLearningPoint?: string | null;
    /** Per-language cutoffs for bilingual course packages. Values are stable TEXT learning-point codes. */
    videoCutoffByLanguage?: Record<string, number | null>;
    textCutoffByLanguage?: Record<string, string | null>;
    status?: TrialRowStatus;
  }[];
}

export interface PackagePlan {
  name: string;
  termMonths: number;
  amountMinor: number;
  currency: string;
  lookupKey: string;
}

export interface PackageCourse {
  code: string;
  slug: string;
  category: string;
  learningMode: LearningMode;
  learningLanguages: PackageLanguage[];
  defaultContentLanguage: PackageLanguage;
  cover?: string;
  localized: Record<string, PackageCourseLocalization>;
  lessons: PackageLesson[];
  trial?: PackageTrial;
  /** 价格随包带入；导入后在目标环境 Stripe 重新创建（PRD §16）。 */
  pricing?: PackagePlan[];
}

export interface PackageManifest {
  format: 'lg-course-package';
  formatVersion: number;
  packageId: string;
  exportedAt: string;
  source: { environment?: string; courseCode?: string; sourceVersion?: string };
  contentHash?: string;
  incomplete: boolean;
  course: PackageCourse;
}

export const PACKAGE_FORMAT = 'lg-course-package';
export const PACKAGE_FORMAT_VERSION = 2;

export function packageFormatVersion(course: PackageCourse): 1 | 2 {
  return course.lessons.some((lesson) => Object.values(lesson.localized).some((loc) => loc.videoSegments?.length)) ? 2 : 1;
}

export function packageVideos(localization: PackageLessonLocalization) {
  return localization.videoSegments ?? (localization.video ? [localization.video] : []);
}

export function packageVideoLearningPoints(localization: PackageLessonLocalization) {
  return localization.videoLearningPoints ?? (localization.video?.learningPoints ?? []).map((point) => ({
    ...point, segmentId: undefined,
  }));
}

export function packageVideoTriggers(localization: PackageLessonLocalization) {
  return localization.videoExhibitTriggers ?? (localization.video?.exhibitTriggers ?? []).map((trigger) => ({
    ...trigger, segmentId: undefined,
  }));
}

export interface PackageValidationIssue {
  level: 'error' | 'warning';
  code: string;
  path?: string;
  message: string;
}

export interface PackageValidationReport {
  errors: PackageValidationIssue[];
  warnings: PackageValidationIssue[];
  incomplete: boolean;
}
