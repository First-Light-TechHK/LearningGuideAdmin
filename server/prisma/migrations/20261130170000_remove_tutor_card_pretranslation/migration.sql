BEGIN;

DROP TRIGGER enqueue_tutor_translations ON "Release";
DROP FUNCTION enqueue_tutor_translations();
DROP TABLE "TutorTranslationQueue";
DROP TABLE "TutorCardTranslation";

COMMIT;
