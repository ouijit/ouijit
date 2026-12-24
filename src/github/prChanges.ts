export const PR_CHANGES = ['review-requested', 'reviewed', 'commented', 'checks', 'merged'] as const;
export type PrChange = (typeof PR_CHANGES)[number];
