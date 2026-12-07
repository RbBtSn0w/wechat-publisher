import { ArticleAssociationError, ArticleAssociationOptions, linkArticle } from '../lib/article-association';
import { deliverReceipt } from '../lib/draft-receipt';

export async function linkArticleCommand(briefPath: string, options: ArticleAssociationOptions) {
  try {
    const result = await linkArticle(briefPath, options);
    if (!await deliverReceipt(result)) process.exitCode = 1;
  } catch (error) {
    await deliverReceipt({ schemaVersion: 1, status: 'failed', association: null,
      diagnostics: [{ severity: 'error', code: error instanceof ArticleAssociationError ? error.code : 'ARTICLE_ASSOCIATION_FAILED',
        message: error instanceof ArticleAssociationError ? error.message : 'Check the association directory and retain the previous recorded association.' }],
      nextAction: 'correct_association' });
    process.exitCode = 1;
  }
}
