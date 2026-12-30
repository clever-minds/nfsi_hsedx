import fs from 'fs';
import path from 'path';
import { pool } from '../core/db/pool';
import { logger } from '../core/logger/logger';

export const SAFETY_COURSE_SLUGS = [
  'chemical-safety-awareness',
  'electrical-safety-awareness',
  'mechanical-safety-awareness',
];

export interface ModulePdfSeedConfig {
  /** Subfolder under `uploads/` (e.g. 'ppt' or 'self-reading') */
  uploadFolder: string;
  /** Human-readable label for logs */
  label: string;
  /** Builds the bilingual lesson title for module N */
  buildTitle: (modNum: number) => string;
  /** SQL LIKE patterns to match an existing PDF lesson in the same section for idempotent updates */
  existingTitlePatterns: [string, string];
}

function extractModuleNumber(sectionTitle: string, fallbackSortOrder: number): number {
  const m = sectionTitle.match(/Module\s+(\d+)/i);
  return m ? parseInt(m[1], 10) : fallbackSortOrder;
}

/**
 * Attaches English & Hindi module PDFs from `uploads/<uploadFolder>/<slug>/{en,hi}/module-XX.pdf`
 * to each existing section of the configured courses. Idempotent across re-runs.
 */
export async function attachModulePdfs(config: ModulePdfSeedConfig) {
  const uploadRoot = path.resolve(process.cwd(), 'uploads', config.uploadFolder);
  const client = await pool.connect();
  let updatedCourses = 0;
  let updatedLessons = 0;

  try {
    await client.query('BEGIN');

    for (const slug of SAFETY_COURSE_SLUGS) {
      const courseRes = await client.query(
        `SELECT id, title FROM courses WHERE slug = $1 AND deleted_at IS NULL LIMIT 1`,
        [slug],
      );

      if (courseRes.rows.length === 0) {
        logger.warn(`Course '${slug}' not found in database; skipping ${config.label} attachment.`);
        continue;
      }

      const course = courseRes.rows[0];
      const sectionsRes = await client.query(
        `SELECT id, title, sort_order
         FROM sections
         WHERE course_id = $1 AND deleted_at IS NULL
         ORDER BY sort_order ASC`,
        [course.id],
      );

      if (sectionsRes.rows.length === 0) {
        logger.warn(`Course '${slug}' has no sections; skipping.`);
        continue;
      }

      logger.info(`Attaching ${config.label} PDFs to '${slug}' (${sectionsRes.rows.length} sections found)...`);
      updatedCourses++;

      for (const sec of sectionsRes.rows) {
        const modNum = extractModuleNumber(sec.title, sec.sort_order);
        const mm = String(modNum).padStart(2, '0');
        const filename = `module-${mm}.pdf`;

        const enDiskPath = path.join(uploadRoot, slug, 'en', filename);
        const hiDiskPath = path.join(uploadRoot, slug, 'hi', filename);
        const hasEn = fs.existsSync(enDiskPath);
        const hasHi = fs.existsSync(hiDiskPath);

        if (!hasEn && !hasHi) {
          logger.warn(`No ${config.label} PDFs found for ${slug} Module ${mm}; skipping section '${sec.title}'.`);
          continue;
        }

        const lessonTitle = config.buildTitle(modNum);

        const existingLesson = await client.query(
          `SELECT id FROM lessons
           WHERE section_id = $1 AND type = 'pdf' AND deleted_at IS NULL
             AND (title LIKE $2 OR title LIKE $3)
           LIMIT 1`,
          [sec.id, config.existingTitlePatterns[0], config.existingTitlePatterns[1]],
        );

        let lessonId: string;
        if (existingLesson.rows.length > 0) {
          lessonId = existingLesson.rows[0].id;
          await client.query(`UPDATE lessons SET title = $1, updated_at = NOW() WHERE id = $2`, [
            lessonTitle,
            lessonId,
          ]);
          await client.query(`DELETE FROM lesson_contents WHERE lesson_id = $1`, [lessonId]);
        } else {
          const maxSortRes = await client.query(
            `SELECT COALESCE(MAX(sort_order), 0) AS max_sort FROM lessons WHERE section_id = $1 AND deleted_at IS NULL`,
            [sec.id],
          );
          const nextSort = Number(maxSortRes.rows[0]?.max_sort ?? 0) + 1;

          const newLesson = await client.query(
            `INSERT INTO lessons (section_id, title, type, sort_order, duration_minutes, gratis_preview, must_complete)
             VALUES ($1, $2, 'pdf', $3, 10, false, true)
             RETURNING id`,
            [sec.id, lessonTitle, nextSort],
          );
          lessonId = newLesson.rows[0].id;
        }

        let contentSort = 1;
        if (hasEn) {
          await client.query(
            `INSERT INTO lesson_contents (lesson_id, type, sort_order, url, language)
             VALUES ($1, 'pdf', $2, $3, 'en')`,
            [lessonId, contentSort++, `/uploads/${config.uploadFolder}/${slug}/en/${filename}`],
          );
        }
        if (hasHi) {
          await client.query(
            `INSERT INTO lesson_contents (lesson_id, type, sort_order, url, language)
             VALUES ($1, 'pdf', $2, $3, 'hi')`,
            [lessonId, contentSort++, `/uploads/${config.uploadFolder}/${slug}/hi/${filename}`],
          );
        }

        updatedLessons++;
      }
    }

    await client.query('COMMIT');
    logger.info(`${config.label} PDF seeding complete: ${updatedCourses} courses, ${updatedLessons} module PDF lessons attached/updated.`);
    return { updatedCourses, updatedLessons };
  } catch (err) {
    await client.query('ROLLBACK');
    logger.error({ err }, `Failed to seed ${config.label} PDFs`);
    throw err;
  } finally {
    client.release();
  }
}
