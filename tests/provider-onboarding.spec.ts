import { test, expect } from '@playwright/test';
import { PROVIDER_REGISTRY } from '../packages/shared/src/providers/registry';
// Offline interface regression: these routes never send a live provider request.
for (const width of [320, 390, 1440]) {
    test(`onboarding links, cloud setup and batch matrix at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        let batches = 0;
        await page.route('**/api/keys', route => route.fulfill({ json: [] }));
        await page.route('**/api/providers', route => route.fulfill({ json: PROVIDER_REGISTRY.map(provider => ({ ...provider, savedKeys: 0 })) }));
        await page.route('**/api/providers/validate', async (route) => {
            batches++;
            expect(route.request().postDataJSON()).toEqual({ includeFreeGeneration: false });
            await route.fulfill({ json: { startedAt: '2026-09-30T00:00:00Z', completedAt: '2026-09-30T00:00:01Z', paidInferenceBudget: 0, includesFreeGeneration: false, providers: PROVIDER_REGISTRY.map(provider => ({ providerId: provider.id, providerName: provider.name, configured: false, overall: 'NOT CONFIGURED', onboarding: provider.onboarding, keys: [] })) } });
        });
        await page.goto('/providers');
        await expect(page.getByRole('link', { name: 'Get API Key', exact: true }).first()).toBeVisible();
        await expect(page.getByRole('heading', { name: 'Needs setup', exact: true })).toBeVisible();
        const links = await page.locator('main a[target="_blank"]').evaluateAll(nodes => nodes.map(node => ({ href: node.getAttribute('href'), rel: node.getAttribute('rel') })));
        expect(links.length).toBeGreaterThan(26);
        for (const link of links) {
            expect(link.href).toMatch(/^https:\/\//);
            expect(link.rel).toContain('noopener');
            expect(link.rel).toContain('noreferrer');
        }
        await expect(page.getByRole('link', { name: 'Setup required', exact: true })).toHaveCount(5);
        await expect(page.getByText('Get Free API Key', { exact: true })).toHaveCount(0);
        await page.getByRole('button', { name: 'Validate All Configured Providers', exact: true }).click();
        await expect(page.getByRole('table')).toBeVisible();
        expect(batches).toBe(1);
        await expect(page.getByRole('row')).toHaveCount(29);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2)).toBe(true);
    });
    test(`Add API Key uses canonical selected-provider onboarding at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        await page.route('**/api/keys', route => route.fulfill({ json: [] }));
        await page.route('**/api/providers', route => route.fulfill({ json: PROVIDER_REGISTRY.map(provider => ({ ...provider, savedKeys: 0 })) }));
        await page.goto('/api-keys');
        await page.getByRole('main').getByRole('button', { name: 'Add API Key', exact: true }).click();
        const dialog = page.getByRole('dialog', { name: 'Add API Key' });
        await dialog.getByRole('combobox').first().selectOption('google-gemini');
        await expect(dialog.getByRole('link', { name: 'Get API Key', exact: true })).toHaveAttribute('href', 'https://aistudio.google.com/api-keys');
        await dialog.getByRole('combobox').first().selectOption('aws-bedrock');
        await expect(dialog.getByRole('link', { name: 'Setup required', exact: true })).toHaveAttribute('href', 'https://docs.aws.amazon.com/bedrock/latest/userguide/getting-started.html');
        await expect(dialog.getByText('Cloud account required', { exact: true })).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2)).toBe(true);
        await dialog.getByRole('button', { name: 'Close', exact: true }).click();
        await expect(dialog).toHaveCount(0);
    });
}

test('cold harness serves its isolated backend through the frontend proxy', async ({ request, baseURL }) => {
    expect(baseURL).toBe('http://127.0.0.1:45173');
    const health = await request.get('/api/health');
    expect(health.status()).toBe(200);
    expect((await health.json()).status).toBe('ok');
    const keys = await request.get('/api/keys');
    expect(await keys.json()).toEqual([]);
    const batch = await request.post('/api/providers/validate', { data: { includeFreeGeneration: false } });
    expect(batch.status()).toBe(200);
    expect((await batch.json()).providers.every((provider: any) => provider.overall === 'NOT CONFIGURED')).toBe(true);
    const allowed = await request.get('http://127.0.0.1:43001/api/health', { headers: { Origin: baseURL! } });
    expect(allowed.headers()['access-control-allow-origin']).toBe(baseURL);
    const denied = await request.get('http://127.0.0.1:43001/api/health', { headers: { Origin: 'https://untrusted.invalid' } });
    expect(denied.status()).toBe(403);
    expect(denied.headers()['access-control-allow-origin']).toBeUndefined();
});

test('configured provider is ready for validation while missing providers stay setup entries', async ({ page }) => {
    await page.route('**/api/keys', route => route.fulfill({ json: [{ id: 'offline-key', providerId: 'groq', status: 'operational' }] }));
    await page.route('**/api/providers', route => route.fulfill({ json: PROVIDER_REGISTRY.map(provider => ({ ...provider, savedKeys: provider.id === 'groq' ? 1 : 0 })) }));
    await page.goto('/providers');
    await expect(page.getByRole('heading', { name: 'Configured providers', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Validate All Configured Providers', exact: true })).toBeEnabled();
    await expect(page.getByRole('heading', { name: 'Needs setup', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Get API Key', exact: true }).first()).toHaveAttribute('href', /^https:\/\//);
});

test('provider load failure offers a retry instead of showing an empty catalog', async ({ page }) => {
    let failed = true;
    await page.route('**/api/keys', route => route.fulfill({ json: [] }));
    await page.route('**/api/providers', route => failed
        ? route.fulfill({ status: 503, json: { error: 'Unavailable' } })
        : route.fulfill({ json: PROVIDER_REGISTRY.map(provider => ({ ...provider, savedKeys: 0 })) }));
    await page.goto('/providers');
    await expect(page.getByRole('alert')).toHaveText('Could not load the provider catalog. Check that the local API Tester server is running.');
    await expect(page.getByText('No providers found matching your criteria')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Validate All Configured Providers' })).toBeDisabled();
    failed = false;
    await page.getByRole('button', { name: 'Retry loading providers' }).click();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Groq', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Validate All Configured Providers' })).toBeEnabled();
});
