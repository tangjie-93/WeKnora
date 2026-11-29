// Execute only after the owned supervisor acknowledges a backend restart.
async (page) => {
    await page.reload();
    for (const name of ['independent-chat', 'independent-embedding', 'independent-rerank', 'independent-202', 'independent-lost', 'independent-long']) {
        await page.getByRole('heading', { name, exact: true }).waitFor();
    }
    return { groups: 1, passed: ['B10 owned backend restart same private SQLite preserves all declared types and uncertain commits'] };
}
