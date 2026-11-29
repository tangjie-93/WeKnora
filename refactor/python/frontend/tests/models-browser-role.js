// Role changed by owned supervisor's fixed SQL in its own private SQLite database.
async (page) => {
    await page.reload();
    await page.getByRole('heading', { name: 'independent-chat', exact: true }).waitFor();
    if (!await page.locator('#create-model-trigger').isDisabled()) throw new Error('viewer create enabled');
    if (await page.getByText('https://models.example.com/v1', { exact: true }).count()) throw new Error('viewer address disclosed');
    if (await page.getByText('仅管理员可见', { exact: true }).count() < 3) throw new Error('hidden address feedback absent');
    await page.screenshot({ path: '/Users/james/Desktop/github/WeKnora/refactor/artifacts/weknora-model-configuration/04-e2e/output/playwright/models-viewer.png' });
    return { groups: 1, passed: ['B11 real current membership viewer hides service addresses and disables creation'] };
}
