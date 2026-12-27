import { logger } from '../core/logger/logger';
import { attachModulePdfs } from './seed-pdf-helper';

export async function seedSelfReadingHandbooks() {
  return attachModulePdfs({
    uploadFolder: 'self-reading',
    label: 'Self Reading',
    buildTitle: (modNum) => `Module ${modNum}: Self Reading Handbook (PDF) / स्व-अध्ययन पुस्तिका (PDF)`,
    existingTitlePatterns: ['Module %: Self Reading Handbook (PDF)%', '%स्व-अध्ययन पुस्तिका%'],
  });
}

if (require.main === module) {
  seedSelfReadingHandbooks()
    .then((res) => {
      logger.info({ res }, 'Finished Self Reading Handbook PDF seed.');
      process.exit(0);
    })
    .catch((err) => {
      logger.error({ err }, 'Self Reading Handbook PDF seed failed.');
      process.exit(1);
    });
}
