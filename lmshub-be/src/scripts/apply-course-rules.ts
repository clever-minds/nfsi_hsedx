import { pool, query } from '../core/db/pool';

/**
 * One-off maintenance script to apply business rules across all existing courses:
 * 1. Set original price (strike_price) = 1200 and discounted price (price) = 540 (55% OFF).
 * 2. Remove all extra lesson previews so at most 1 lesson per course has gratis_preview = true
 *    (and 0 lesson previews if the course already has a promo_video_url).
 */
async function main() {
  console.log('Applying pricing (MRP ₹1200 -> ₹540, 55% OFF) to all courses...');
  const priceRes = await query(
    `UPDATE courses
        SET strike_price = 1200,
            price = 540,
            updated_at = now()
      WHERE deleted_at IS NULL
      RETURNING id`,
  );
  console.log(`Updated pricing on ${priceRes.length} course(s).`);

  console.log('Resetting all lesson gratis_preview flags to false...');
  await query(`UPDATE lessons SET gratis_preview = false WHERE gratis_preview = true`);

  const courses = await query<{
    id: string;
    title: string;
    promo_video_media_id: string | null;
    meta: Record<string, unknown> | null;
  }>(
    `SELECT id, title, promo_video_media_id, meta
       FROM courses
      WHERE deleted_at IS NULL`,
  );

  let enabledCount = 0;
  for (const c of courses) {
    const hasPromo =
      Boolean(c.promo_video_media_id) ||
      Boolean(c.meta && typeof c.meta === 'object' && typeof c.meta.promo_video_url === 'string' && c.meta.promo_video_url.trim());

    if (hasPromo) {
      console.log(`- "${c.title}": has promo video -> keeping hero promo as the single preview.`);
      continue;
    }

    const firstLesson = await query<{ id: string; title: string }>(
      `UPDATE lessons
          SET gratis_preview = true
        WHERE id = (
          SELECT l.id
            FROM lessons l
            JOIN sections s ON s.id = l.section_id
           WHERE s.course_id = $1
             AND s.deleted_at IS NULL
             AND l.deleted_at IS NULL
           ORDER BY s.sort_order ASC, l.sort_order ASC
           LIMIT 1
        )
        RETURNING id, title`,
      [c.id],
    );

    if (firstLesson[0]) {
      enabledCount++;
      console.log(`- "${c.title}": enabled 1 preview lesson ("${firstLesson[0].title}").`);
    } else {
      console.log(`- "${c.title}": no lessons found.`);
    }
  }

  console.log(`Done. Enabled 1 preview lesson on ${enabledCount} course(s) without promo video.`);
}

main()
  .catch((err) => {
    console.error('Failed to apply course rules:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
