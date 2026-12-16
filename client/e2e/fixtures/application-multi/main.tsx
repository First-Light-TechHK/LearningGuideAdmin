import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { UnderstandingPanel } from '../../../src/backoffice/pages/course-editor/UnderstandingPanel';
import type { Lesson } from '../../../src/backoffice/contracts/course';

const initial = {
  id: 'lesson', code: 'L001', sortOrder: 1, localizations: [{ language: 'en-GB', title: 'Test lesson' }],
  questions: [], applicationTest: { enabled: true, scenario: 'First question', referenceAnswer: 'First answer',
    questions: [{ id: 'first', question: 'First question', referenceAnswer: 'First answer' }] },
} as unknown as Lesson;
function Fixture() {
  const [lesson, setLesson] = useState(initial);
  const [language, setLanguage] = useState('en-GB');
  return <><button onClick={() => setLanguage(language === 'en-GB' ? 'zh-CN' : 'en-GB')}>Switch content language</button>
    <UnderstandingPanel locale="en-GB" courseId="course" lesson={lesson} language={language} busy={false} canEdit
      setBusy={() => {}} onNotice={() => {}} onSaved={async () => {
        const response = await fetch('/api/fixture'); setLesson(await response.json());
      }} /></>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
