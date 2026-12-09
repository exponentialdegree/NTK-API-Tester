/** Express + production adapters + migration + real SQLite; only external HTTP mocked. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('node-fetch', () => ({ default: vi.fn() }));
import fetch from 'node-fetch';
import express from 'express';
import request from 'supertest';
import { db, apiKeys, apiTests, providerModels, providerKeyData, usageRecords, quotaSnapshots, eq } from '@ntk/db';
import { keysRouter } from '../../routes/keys.js';
import { providersRouter } from '../../routes/providers.js';
import { modelsRouter } from '../../routes/models.js';
const app = express();
app.use(express.json());
app.use('/api/keys', keysRouter);
app.use('/api/providers', providersRouter);
app.use('/api/models', modelsRouter);
const mocked = vi.mocked(fetch);
const gemModel = { name: 'models/gemini-text', supportedGenerationMethods: ['generateContent'], inputTokenLimit: 10000, outputTokenLimit: 1000 };
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body, headers: new Map() }) as any;
const error = (status: number) => ({ ok: false, status, text: async () => JSON.stringify({ error: { status: 'UNAUTHENTICATED' } }), headers: new Map() }) as any;
beforeEach(() => { mocked.mockReset(); db.delete(providerKeyData).run(); db.delete(quotaSnapshots).run(); db.delete(usageRecords).run(); db.delete(apiTests).run(); db.delete(providerModels).run(); db.delete(apiKeys).run(); });
async function save(providerId: string) { const result = await request(app).post('/api/keys').send({ providerId, apiKey: 'synthetic-provider-key', friendlyName: 'Offline ' + providerId }); expect(result.status).toBe(201); return result.body.id as string; }
describe('consolidated provider validation', () => {
    it('missing credentials are setup entries, not failures; no upstream HTTP', async () => {
        const result = await request(app).post('/api/providers/validate').send({ includeFreeGeneration: true });
        expect(result.status).toBe(200);
        expect(result.body.providers).toHaveLength(28);
        expect(result.body.providers.every((p: any) => p.overall === 'NOT CONFIGURED')).toBe(true);
        expect(mocked).not.toHaveBeenCalled();
    });
    it('one invalid credential does not prevent validation of another provider', async () => {
        await save('google-gemini');
        const zen = await save('opencode-zen');
        mocked.mockImplementation(async (url) => String(url).includes('googleapis') ? error(401) : ok({ data: [{ id: 'big-pickle' }] }));
        const result = await request(app).post('/api/providers/validate').send({});
        expect(result.status).toBe(200);
        expect(result.body.providers.find((p: any) => p.providerId === 'google-gemini').keys[0].authentication).toBe('FAIL — INVALID/REVOKED CREDENTIAL');
        expect(result.body.providers.find((p: any) => p.providerId === 'opencode-zen').keys[0]).toMatchObject({ authentication: 'PASS', modelCount: 1, persistence: 'PASS' });
        expect(db.select().from(providerModels).where(eq(providerModels.apiKeyId, zen)).all()).toHaveLength(1);
        expect(db.select().from(usageRecords).all()).toHaveLength(0);
        expect(JSON.stringify(result.body)).not.toContain('synthetic-provider-key');
    });
    it('native Gemini persists real token limits, protocol and unknown pricing with no paid inference', async () => {
        const id = await save('google-gemini');
        mocked.mockResolvedValue(ok({ models: [gemModel] }));
        const result = await request(app).post('/api/providers/validate').send({ includeFreeGeneration: true });
        expect(result.body.providers.find((p: any) => p.providerId === 'google-gemini').keys[0]).toMatchObject({ authentication: 'PASS', discovery: 'PASS', generation: 'SKIPPED — PAID GENERATION NOT AUTHORIZED', overall: 'REQUIRES PAID VALIDATION' });
        expect(mocked).toHaveBeenCalledTimes(1);
        expect(db.select().from(providerModels).where(eq(providerModels.apiKeyId, id)).all()[0]).toMatchObject({ contextLength: 10000, maxOutputTokens: 1000, endpointProtocol: 'generate_content', pricingClassification: 'unknown', inputPrice: null, outputPrice: null });
        expect(db.select().from(usageRecords).all()).toHaveLength(0);
        expect(db.select().from(apiTests).all()).toHaveLength(1);
    });
    it('one documented zero-price Zen request persists usage/history/access, and a later validation skips repeated generation', async () => {
        const id = await save('opencode-zen');
        mocked.mockImplementation(async (_url, options) => options?.method === 'POST' ? ok({ choices: [{ message: { content: 'NTK ZEN OK' } }], usage: { prompt_tokens: 8, completion_tokens: 5, total_tokens: 13 } }) : ok({ data: [{ id: 'big-pickle' }] }));
        const result = await request(app).post('/api/providers/validate').send({ includeFreeGeneration: true });
        expect(result.body.providers.find((p: any) => p.providerId === 'opencode-zen').keys[0]).toMatchObject({ generation: 'PASS', overall: 'READY', observedUsage: 'NTK OBSERVATION PERSISTED' });
        expect(mocked.mock.calls.filter(call => call[1]?.method === 'POST')).toHaveLength(1);
        expect(db.select().from(usageRecords).all()[0]).toMatchObject({ source: 'ntk_tester_observed', totalTokens: 13, estimatedCost: 0 });
        expect(db.select().from(providerModels).where(eq(providerModels.apiKeyId, id)).all()[0].accessClassification).toBe('verified_generation');
        const repeat = await request(app).post('/api/providers/validate').send({ includeFreeGeneration: true });
        expect(repeat.body.providers.find((p: any) => p.providerId === 'opencode-zen').keys[0].generation).toContain('PREVIOUS RESULT');
        expect(mocked.mock.calls.filter(call => call[1]?.method === 'POST')).toHaveLength(1);
        expect(db.select().from(usageRecords).all()).toHaveLength(1);
        expect(db.select().from(providerModels).where(eq(providerModels.apiKeyId, id)).all()[0].accessClassification).toBe('verified_generation');
        await request(app).post('/api/models/key/' + id + '/refresh').send({});
        expect(db.select().from(providerModels).where(eq(providerModels.apiKeyId, id)).all()[0].accessClassification).toBe('verified_generation');
    });
    it('skips OpenRouter generation without inventing a rate-limit result', async () => {
        await save('openrouter');
        mocked.mockImplementation(async (url) => String(url).endsWith('/key') ? ok({ data: { is_free_tier: true, usage: 0 } }) : ok({ data: [{ id: 'free-a', pricing: { prompt: '0', completion: '0' }, architecture: { input_modalities: ['text'], output_modalities: ['text'] } }] }));
        const result = await request(app).post('/api/providers/validate').send({ includeFreeGeneration: true });
        expect(result.body.providers.find((p: any) => p.providerId === 'openrouter').keys[0]).toMatchObject({
            authentication: 'PASS', discovery: 'PASS', generation: 'NOT TESTED — BATCH GENERATION DISABLED', overall: 'GENERATION NOT VERIFIED',
        });
        expect(mocked.mock.calls.every(call => call[1]?.method !== 'POST')).toBe(true);
        expect(db.select().from(usageRecords).all()).toHaveLength(0);
    });
    it('reports a saved successful OpenRouter generation without attempting another', async () => {
        const id = await save('openrouter');
        db.insert(apiTests).values({ id: 'synthetic-prior-generation', apiKeyId: id, providerId: 'openrouter', testType: 'generation', status: 'pass', model: 'synthetic-model' }).run();
        mocked.mockImplementation(async (url) => String(url).endsWith('/key') ? ok({ data: { is_free_tier: true, usage: 0 } }) : ok({ data: [{ id: 'synthetic-model' }] }));
        const result = await request(app).post('/api/providers/validate').send({ includeFreeGeneration: true });
        expect(result.body.providers.find((p: any) => p.providerId === 'openrouter').keys[0]).toMatchObject({
            generation: 'LIVE GENERATION VERIFIED — PREVIOUS RESULT', generationModel: 'synthetic-model', overall: 'READY',
        });
        expect(mocked.mock.calls.every(call => call[1]?.method !== 'POST')).toBe(true);
    });
    it('does not erase a saved catalog or call it operational when discovery fails after authentication', async () => {
        const id = await save('opencode-zen');
        mocked.mockResolvedValue(ok({ data: [{ id: 'big-pickle' }] }));
        await request(app).post('/api/keys/' + id + '/test').send({ mode: 'lightweight' });
        mocked.mockResolvedValueOnce(ok({ data: [] })).mockResolvedValueOnce(error(503));
        const result = await request(app).post('/api/keys/' + id + '/test').send({ mode: 'lightweight' });
        expect(result.body.status).toBe('unknown_error');
        expect(result.body.persisted.modelsPersisted).toBe(false);
        expect(db.select().from(providerModels).where(eq(providerModels.apiKeyId, id)).all()).toHaveLength(1);
    });
    it('rejects catalog-only setup without sending a credential and continues the matrix', async () => {
        await save('aws-bedrock');
        const result = await request(app).post('/api/providers/validate').send({ includeFreeGeneration: true });
        expect(result.body.providers.find((p: any) => p.providerId === 'aws-bedrock').overall).toContain('SETUP REQUIRED');
        expect(mocked).not.toHaveBeenCalled();
    });
    it('classifies an upstream discovery outage separately from application persistence failure', async () => {
        await save('opencode-zen');
        mocked.mockResolvedValueOnce(ok({ data: [] })).mockResolvedValueOnce(error(503));
        const result = await request(app).post('/api/providers/validate').send({});
        expect(result.status).toBe(200);
        expect(result.body.providers.find((p: any) => p.providerId === 'opencode-zen').keys[0]).toMatchObject({
            authentication: 'PASS', discovery: 'FAIL — PROVIDER/ENDPOINT PROBLEM', overall: 'FAIL — PROVIDER/ENDPOINT PROBLEM'
        });
        expect(db.select().from(apiTests).all()).toHaveLength(1);
    });
    it('rejects paid Zen models before HTTP in the shared model route', async () => {
        const id = await save('opencode-zen');
        mocked.mockResolvedValue(ok({ data: [{ id: 'glm-5.3' }] }));
        await request(app).post('/api/keys/' + id + '/test').send({ mode: 'lightweight' });
        const before = mocked.mock.calls.length;
        expect((await request(app).post('/api/models/key/' + id + '/test/glm-5.3').send({ zeroCostOnly: true })).status).toBe(409);
        expect(mocked).toHaveBeenCalledTimes(before);
    });
});
