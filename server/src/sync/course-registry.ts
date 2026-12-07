/** 旧课时同步接口的数据契约。 */
export interface CatalogueLesson {
  externalId: string;
  title: string;
}

export interface CatalogueCourse {
  externalId: string;
  title: string;
  description?: string;
  lessons: CatalogueLesson[];
  courseCode?: string;
  localCourseId?: string | null;
  legacyExternalId?: string;
  courseStatus?: 'active' | 'offline';
}

// 旧入口依赖 `Course.externalId`，当前课程目录的 slug 可能因导入而变化。
export const legacyCourseTitles: ReadonlyMap<string, string> = new Map([
  ['epicureanism', 'Epicureanism'],
  ['stoicism', 'Stoicism'],
  ['quintus-horatius-flaccus', 'Quintus Horatius Flaccus'],
  ['modeling-life', 'Modeling life'],
]);
