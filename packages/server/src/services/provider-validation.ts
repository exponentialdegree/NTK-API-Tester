import { db, apiKeys, apiTests, providerModels, eq, and, desc } from '@ntk/db';
import { PROVIDER_REGISTRY, sanitizeProviderErrorDetail } from '@ntk/shared';
import type { ProviderValidationReport, ProviderKeyValidation, ProviderValidationRow } from '@ntk/shared';
import { testKey } from './key-validation.js';
import { testStoredModel } from './model-validation.js';
/** Sequential and bounded. Uses exactly the single-key/model production services. */
export async function validateConfiguredProviders(includeFreeGeneration = false): Promise<ProviderValidationReport> {
    const startedAt = new Date().toISOString();
    const keys = db.select().from(apiKeys).all();
    const providers: ProviderValidationRow[] = [];
    for (const provider of PROVIDER_REGISTRY) {
        const saved = keys.filter(key => key.providerId === provider.id);
        const checks: ProviderKeyValidation[] = [];
        let attemptedGeneration = false;
        for (const key of saved) {
            const check: ProviderKeyValidation = { keyId: key.id, authentication: 'NOT VERIFIED', discovery: 'NOT VERIFIED',
                metadata: 'NOT VERIFIED', modelCount: 0, generation: 'SKIPPED — NO SAFE TEST MODEL', generationModel: null,
                quota: 'NOT EXPOSED', observedUsage: 'NO NEW OBSERVATION', persistence: 'NOT VERIFIED',
                overall: 'PARTIAL', reason: '', lightweight: null, generated: null };
            try {
                const prior = db.select().from(apiTests).where(and(eq(apiTests.apiKeyId, key.id), eq(apiTests.testType, 'generation'))).orderBy(desc(apiTests.timestamp)).all();
                const result = await testKey(key, 'lightweight');
                check.lightweight = result;
                check.authentication = result.auth.ok ? 'PASS' : failureCategory(result.auth.error);
                check.discovery = result.auth.ok ? result.models.error ? failureCategory(result.models.error) : 'PASS' : 'NOT VERIFIED';
                check.metadata = check.discovery === 'PASS' ? 'PASS — KNOWN/UNKNOWN FIELDS PRESERVED' : 'NOT VERIFIED';
                check.modelCount = result.models.count;
                check.quota = result.quota || result.providerKeyData ? 'PROVIDER METADATA COLLECTED' : 'NOT EXPOSED';
                check.persistence = result.persisted.modelsPersisted && result.persisted.testHistoryPersisted ? 'PASS' : 'PARTIAL';
                if (prior.some(row => row.status === 'pass')) {
                    check.generation = 'LIVE GENERATION VERIFIED — PREVIOUS RESULT';
                    check.generationModel = prior.find(row => row.status === 'pass')?.model ?? null;
                    check.reason = 'Preserved successful generation evidence; no redundant request.';
                }
                else if (provider.id === 'openrouter') {
                    check.generation = 'NOT TESTED — BATCH GENERATION DISABLED';
                    check.reason = 'This batch checks OpenRouter authentication and model discovery only. No generation was requested.';
                }
                else if (result.auth.ok && check.discovery === 'PASS') {
                    // Only Zen currently has independently documented zero-price metadata and a second adapter guard.
                    const safe = db.select().from(providerModels).where(eq(providerModels.apiKeyId, key.id)).all().find(model => provider.id === 'opencode-zen' && model.pricingClassification === 'free' && model.inputPrice === 0 &&
                        model.outputPrice === 0 && model.supportsText === true && model.endpointProtocol === 'chat_completions');
                    if (safe && includeFreeGeneration && !attemptedGeneration) {
                        attemptedGeneration = true;
                        const generated = await testStoredModel(key.id, safe.modelId, { prompt: 'Reply with exactly: NTK ZEN OK', maxTokens: 32, zeroCostOnly: true });
                        check.generated = generated;
                        check.generationModel = safe.modelId;
                        check.reason = generated.error?.message || (generated.ok ? 'One documented zero-price text request completed.' : 'Provider rejected the request.');
                        check.generation = generated.ok ? 'PASS' : generated.error?.code === 'rate_limited' ? 'DEFERRED — PROVIDER RATE LIMIT' : failureCategory(generated.error?.message);
                        check.observedUsage = generated.observedUsagePersisted ? 'NTK OBSERVATION PERSISTED' : 'NO NEW OBSERVATION';
                        if (!generated.testHistoryPersisted)
                            check.persistence = 'FAIL — APPLICATION DEFECT';
                    }
                    else {
                        check.generation = 'SKIPPED — PAID GENERATION NOT AUTHORIZED';
                        check.reason = provider.id === 'google-gemini' ? 'Model discovery does not expose project billing tier; $0 testing cannot be confirmed.' : safe ? 'Free generation is disabled or this provider already attempted one request in the batch.' : 'No model with independently established zero-cost inference and executable text protocol.';
                    }
                }
                else {
                    check.reason = result.auth.error || result.models.error || 'Authentication/discovery did not pass';
                }
                check.overall = !result.auth.ok ? check.authentication : result.models.error ? check.discovery :
                    check.persistence.startsWith('FAIL') || !result.persisted.modelsPersisted || !result.persisted.testHistoryPersisted ? 'FAIL — APPLICATION DEFECT' :
                        check.generation === 'PASS' || check.generation.startsWith('LIVE GENERATION VERIFIED') ? 'READY' :
                            check.generation.startsWith('DEFERRED') ? 'READY WITH EXTERNAL PROVIDER LIMITATION' :
                                check.generation.startsWith('FAIL') ? check.generation :
                                    check.generation.startsWith('NOT TESTED') ? 'GENERATION NOT VERIFIED' : 'REQUIRES PAID VALIDATION';
            }
            catch (error) {
                check.reason = sanitizeProviderErrorDetail(error instanceof Error ? error.message : String(error)) || 'Validation failed';
                check.overall = /not implemented|requires configuration|requires a base URL/i.test(check.reason) ? 'SETUP REQUIRED — INTEGRATION NOT IMPLEMENTED OR INCOMPLETE' : 'FAIL — APPLICATION DEFECT';
            }
            checks.push(check);
        }
        const failed = checks.find(check => check.overall.startsWith('FAIL') || check.overall.startsWith('SETUP'));
        providers.push({ providerId: provider.id, providerName: provider.name, configured: saved.length > 0,
            onboarding: provider.onboarding ?? null, keys: checks,
            overall: !saved.length ? 'NOT CONFIGURED' : failed?.overall ?? checks.find(check => check.overall !== 'READY')?.overall ?? 'READY' });
    }
    return { startedAt, completedAt: new Date().toISOString(), paidInferenceBudget: 0, includesFreeGeneration: includeFreeGeneration, providers };
}
function failureCategory(message?: string): string {
    const text = message?.toLowerCase() ?? '';
    if (/429|rate limit/.test(text))
        return 'DEFERRED — PROVIDER RATE LIMIT';
    if (/401|invalid|revoked/.test(text))
        return 'FAIL — INVALID/REVOKED CREDENTIAL';
    if (/403|billing|permission|restriction|not enabled/.test(text))
        return 'FAIL — PROVIDER/ACCOUNT RESTRICTION';
    if (/404|500|502|503|timeout/.test(text))
        return 'FAIL — PROVIDER/ENDPOINT PROBLEM';
    return 'FAIL — NOT YET CLASSIFIED';
}
