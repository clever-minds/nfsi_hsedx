import { logger } from '../core/logger/logger';
import { attachModulePdfs } from './seed-pdf-helper';

export async function seedPptPresentations() {
  return attachModulePdfs({
    uploadFolder: 'ppt',
    label: 'PPT',
    buildTitle: (modNum) => `Module ${modNum}: Presentation Slides (PDF) / प्रेजेंटेशन स्लाइड्स (PDF)`,
    existingTitlePatterns: ['Module %: Presentation Slides (PDF)%', '%प्रेजेंटेशन स्लाइड्स%'],
  });
}

if (require.main === module) {
  seedPptPresentations()
    .then((res) => {
      logger.info({ res }, 'Finished PPT PDF seed.');
      process.exit(0);
    })
    .catch((err) => {
      logger.error({ err }, 'PPT PDF seed failed.');
      process.exit(1);
    });
}
