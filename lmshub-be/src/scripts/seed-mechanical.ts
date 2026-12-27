import fs from 'fs';
import path from 'path';
import { seedCourseFromJson } from './seed-course-helper';
import { pool } from '../core/db/pool';
import { logger } from '../core/logger/logger';

interface QuestionOption {
  text: string;
  is_correct: boolean;
}

interface QuestionItem {
  q_num: number;
  question_id?: string;
  module?: string | number;
  topic?: string;
  difficulty?: string;
  explanation?: string;
  question_text: string;
  options: QuestionOption[];
}

export async function seedMechanicalSafetyCourse() {
  const jsonPath = path.join(__dirname, 'data/mechanical_safety_data.json');
  const courseRes = await seedCourseFromJson(jsonPath);

  const questionsPath = path.join(__dirname, 'data/mechanical_safety_questions.json');
  if (!fs.existsSync(questionsPath)) {
    logger.warn(`Questions file not found at: ${questionsPath}`);
    return courseRes;
  }

  const questionsData: QuestionItem[] = JSON.parse(fs.readFileSync(questionsPath, 'utf-8'));
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { courseId } = courseRes;

    const insRes = await client.query(
      `SELECT ip.user_id FROM courses c JOIN instructor_profiles ip ON ip.id = c.instructor_id WHERE c.id = $1`,
      [courseId],
    );
    const instructorUserId = insRes.rows[0]?.user_id ?? null;

    const secRes = await client.query(
      `SELECT id FROM sections WHERE course_id = $1 ORDER BY sort_order DESC LIMIT 1`,
      [courseId],
    );
    const lastSectionId = secRes.rows[0]?.id ?? null;

    // 1. Question Bank Seeder (reuse category-scoped bank if previously seeded)
    const bankName = 'Mechanical Safety Awareness - Question Bank | मैकेनिकल सेफ्टी प्रश्न बैंक';
    let bankId: string;
    const existingBank = await client.query(
      'SELECT id FROM question_banks WHERE (course_id = $1 OR name = $2) AND deleted_at IS NULL LIMIT 1',
      [courseId, bankName],
    );

    if (existingBank.rows.length > 0) {
      bankId = existingBank.rows[0].id;
      await client.query('UPDATE question_banks SET course_id = $1, updated_at = NOW() WHERE id = $2', [courseId, bankId]);
      const oldQuestions = await client.query('SELECT id FROM questions WHERE question_bank_id = $1', [bankId]);
      for (const qRow of oldQuestions.rows) {
        await client.query('DELETE FROM question_options WHERE question_id = $1', [qRow.id]);
        await client.query('DELETE FROM quiz_questions WHERE question_id = $1', [qRow.id]);
      }
      await client.query('DELETE FROM questions WHERE question_bank_id = $1', [bankId]);
    } else {
      const newBank = await client.query(
        `INSERT INTO question_banks (name, course_id, description, created_by)
         VALUES ($1, $2, $3, $4)
         RETURNING id`,
        [
          bankName,
          courseId,
          'Comprehensive 100-question bilingual (EN/HI) bank for Mechanical Safety Awareness covering machine hazards, guarding, hand/power tools, grinding, rigging, LOTO, and emergency response.',
          instructorUserId,
        ],
      );
      bankId = newBank.rows[0].id;
    }

    // 2. Insert all Questions and Options
    const insertedQuestionIds: string[] = [];
    for (const qItem of questionsData) {
      const meta = {
        question_id: qItem.question_id,
        module: qItem.module,
        topic: qItem.topic,
        difficulty: qItem.difficulty,
      };
      const qRes = await client.query(
        `INSERT INTO questions (question_bank_id, type, question_text, points, answer_explanation, meta)
         VALUES ($1, 'single_choice', $2, 1, $3, $4)
         RETURNING id`,
        [bankId, qItem.question_text, qItem.explanation || null, JSON.stringify(meta)],
      );
      const questionId = qRes.rows[0].id;
      insertedQuestionIds.push(questionId);

      for (let oIdx = 0; oIdx < qItem.options.length; oIdx++) {
        const opt = qItem.options[oIdx];
        await client.query(
          `INSERT INTO question_options (question_id, option_text, is_correct, sort_order)
           VALUES ($1, $2, $3, $4)`,
          [questionId, opt.text, opt.is_correct, oIdx + 1],
        );
      }
    }

    // 3. Quiz Seeder
    const quizTitle = 'Mechanical Safety Awareness - Final Assessment | अंतिम मूल्यांकन परीक्षा';
    let quizId: string;
    const existingQuiz = await client.query(
      'SELECT id FROM quizzes WHERE course_id = $1 AND deleted_at IS NULL LIMIT 1',
      [courseId],
    );

    if (existingQuiz.rows.length > 0) {
      quizId = existingQuiz.rows[0].id;
      await client.query('DELETE FROM quiz_questions WHERE quiz_id = $1', [quizId]);
      await client.query(
        `UPDATE quizzes SET
          title = $1, description = $2, time_limit_minutes = 60, max_attempts = 3,
          passing_score = 80.00, show_answers_after_completion = true, is_active = true,
          total_pointsts = $3, section_id = $4, updated_at = NOW()
        WHERE id = $5`,
        [
          quizTitle,
          'Comprehensive 100-question final assessment covering all 11 modules of Mechanical Safety Awareness. Minimum 80% passing score is required.',
          insertedQuestionIds.length,
          lastSectionId,
          quizId,
        ],
      );
    } else {
      const newQuiz = await client.query(
        `INSERT INTO quizzes (
          course_id, section_id, title, description, time_limit_minutes,
          randomize_questions, randomize_options, max_attempts, passing_score,
          show_answers_after_completion, is_active, total_pointsts
        ) VALUES (
          $1, $2, $3, $4, 60,
          false, false, 3, 80.00,
          true, true, $5
        ) RETURNING id`,
        [
          courseId,
          lastSectionId,
          quizTitle,
          'Comprehensive 100-question final assessment covering all 11 modules of Mechanical Safety Awareness. Minimum 80% passing score is required.',
          insertedQuestionIds.length,
        ],
      );
      quizId = newQuiz.rows[0].id;
    }

    for (let qIdx = 0; qIdx < insertedQuestionIds.length; qIdx++) {
      await client.query(
        `INSERT INTO quiz_questions (quiz_id, question_id, sort_order)
         VALUES ($1, $2, $3)`,
        [quizId, insertedQuestionIds[qIdx], qIdx + 1],
      );
    }

    await client.query('COMMIT');
    logger.info(`Seeded Mechanical Safety Question Bank (${insertedQuestionIds.length} questions) and Final Assessment Quiz (${quizId}).`);
    return { ...courseRes, totalQuestions: insertedQuestionIds.length, bankId, quizId };
  } catch (err) {
    await client.query('ROLLBACK');
    logger.error({ err }, 'Failed to seed Mechanical Safety Question Bank & Quiz');
    throw err;
  } finally {
    client.release();
  }
}

if (require.main === module) {
  seedMechanicalSafetyCourse()
    .then((res) => {
      logger.info({ res }, 'Finished Mechanical Safety course seed.');
      process.exit(0);
    })
    .catch((err) => {
      logger.error({ err }, 'Mechanical Safety seed failed.');
      process.exit(1);
    });
}
