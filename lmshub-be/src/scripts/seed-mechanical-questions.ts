import fs from 'fs';
import path from 'path';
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

export async function seedMechanicalSafetyQuestions() {
  const questionsPath = path.join(__dirname, 'data/mechanical_safety_questions.json');
  if (!fs.existsSync(questionsPath)) {
    throw new Error(`Questions file not found at: ${questionsPath}`);
  }
  const questionsData: QuestionItem[] = JSON.parse(fs.readFileSync(questionsPath, 'utf-8'));

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 1. Ensure Mechanical Safety category exists
    const catSlug = 'mechanical-safety';
    const catRes = await client.query('SELECT id FROM categories WHERE slug = $1 AND deleted_at IS NULL', [catSlug]);
    let categoryId: string;
    if (catRes.rows.length > 0) {
      categoryId = catRes.rows[0].id;
    } else {
      const newCat = await client.query(
        `INSERT INTO categories (name, slug, ikon, description, sort_order, is_active)
         VALUES ($1, $2, $3, $4, 5, true)
         RETURNING id`,
        ['Mechanical Safety', catSlug, '⚙️', 'Mechanical Safety, machine guarding, tools, rigging, and industrial equipment safety training.'],
      );
      categoryId = newCat.rows[0].id;
      logger.info(`Created category: Mechanical Safety (${categoryId})`);
    }

    // 2. Resolve creator user_id
    const insRes = await client.query('SELECT user_id FROM instructor_profiles LIMIT 1');
    const createdBy = insRes.rows[0]?.user_id ?? (await client.query('SELECT id FROM users LIMIT 1')).rows[0]?.id ?? null;

    // 3. Question Bank Seeder (category-scoped since course is not yet seeded)
    const bankName = 'Mechanical Safety Awareness - Question Bank | मैकेनिकल सेफ्टी प्रश्न बैंक';
    let bankId: string;
    const existingBank = await client.query(
      'SELECT id FROM question_banks WHERE name = $1 AND deleted_at IS NULL LIMIT 1',
      [bankName],
    );

    if (existingBank.rows.length > 0) {
      bankId = existingBank.rows[0].id;
      const oldQuestions = await client.query('SELECT id FROM questions WHERE question_bank_id = $1', [bankId]);
      for (const qRow of oldQuestions.rows) {
        await client.query('DELETE FROM question_options WHERE question_id = $1', [qRow.id]);
        await client.query('DELETE FROM quiz_questions WHERE question_id = $1', [qRow.id]);
      }
      await client.query('DELETE FROM questions WHERE question_bank_id = $1', [bankId]);
    } else {
      const newBank = await client.query(
        `INSERT INTO question_banks (name, category_id, description, created_by)
         VALUES ($1, $2, $3, $4)
         RETURNING id`,
        [
          bankName,
          categoryId,
          'Comprehensive 100-question bilingual (EN/HI) bank for Mechanical Safety Awareness.',
          createdBy,
        ],
      );
      bankId = newBank.rows[0].id;
    }

    // 4. Insert all Questions and Options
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

      for (let oIdx = 0; oIdx < qItem.options.length; oIdx++) {
        const opt = qItem.options[oIdx];
        await client.query(
          `INSERT INTO question_options (question_id, option_text, is_correct, sort_order)
           VALUES ($1, $2, $3, $4)`,
          [questionId, opt.text, opt.is_correct, oIdx + 1],
        );
      }
    }

    await client.query('COMMIT');
    logger.info(`Seeded Mechanical Safety Question Bank '${bankName}' (${questionsData.length} questions).`);
    return { bankId, categoryId, totalQuestions: questionsData.length };
  } catch (err) {
    await client.query('ROLLBACK');
    logger.error({ err }, 'Failed to seed Mechanical Safety Question Bank');
    throw err;
  } finally {
    client.release();
  }
}

if (require.main === module) {
  seedMechanicalSafetyQuestions()
    .then((res) => {
      logger.info({ res }, 'Finished Mechanical Safety question bank seed.');
      process.exit(0);
    })
    .catch((err) => {
      logger.error({ err }, 'Mechanical Safety question bank seed failed.');
      process.exit(1);
    });
}
