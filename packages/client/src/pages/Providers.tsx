import ProviderOnboarding from "@/components/ProviderOnboarding";
import type { ProviderValidationReport } from "@ntk/shared";
import { useEffect, useState } from "react";
import { api, type ProviderListItem } from "@/lib/api";
import ProviderIcon from "@/components/ProviderIcon";
import StatusBadge from "@/components/StatusBadge";
import { ExternalLink, Key, CheckCircle2, AlertTriangle, BookOpen } from "lucide-react";

const SUPPORT_LEVEL_LABELS: Record<string, string> = {
  native_adapter: "Native adapter",
  openai_compatible_verified: "Verified (OpenAI-compatible)",
  unverified_openai_compatible: "Unverified (OpenAI-compatible)",
  requires_configuration: "Requires configuration",
  catalog_only: "Catalog only",
};

/**
 * The provider catalog is rendered from the server's canonical
 * GET /api/providers response (backed by the shared PROVIDER_REGISTRY).
 * There is no duplicate client-side provider catalog.
 */
export default function Providers() {
  const [providers, setProviders] = useState<ProviderListItem[]>([]);
  const [keys, setKeys] = useState<Awaited<ReturnType<typeof api.getKeys>>>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [validating, setValidating] = useState(false);
  const [validation, setValidation] = useState<ProviderValidationReport | null>(null);
  const [validationError, setValidationError] = useState("");
  const [includeFreeGeneration, setIncludeFreeGeneration] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [filterCategory, setFilterCategory] = useState("all");

  useEffect(() => {
    load();
  }, []);

  async function load() {
    setLoading(true);
    setLoadError(false);
    try {
      const [providerRows, keyRows] = await Promise.all([api.getProviders(), api.getKeys()]);
      setProviders(providerRows);
      setKeys(keyRows);
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }

  async function validate() {
    setValidating(true); setValidationError("");
    try { setValidation(await api.validateProviders(includeFreeGeneration)); await load(); }
    catch (error) { setValidationError(error instanceof Error ? error.message : 'Validation failed'); }
    finally { setValidating(false); }
  }

  // Runtime status per provider derived from the user's keys.
  const statusByProvider: Record<string, string> = {};
  keys.forEach((k) => {
    if (!statusByProvider[k.providerId] || k.status === "operational") {
      statusByProvider[k.providerId] = k.status;
    }
  });

  const filtered = providers.filter((p) => {
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      if (!p.id.includes(q) && !p.name.toLowerCase().includes(q) && !p.description.toLowerCase().includes(q)) return false;
    }
    if (filterCategory !== "all" && p.category !== filterCategory) return false;
    return true;
  });

  const categories = [...new Set(providers.map((p) => p.category))];

  return (
    <div className="space-y-6">
      <div>
        <span className="badge-info">Providers</span>
        <h1 className="mt-2 text-2xl font-bold text-gray-900">AI Provider Catalog</h1>
        <p className="text-gray-600 text-sm">Browse all supported AI providers and their configuration status.</p>
      </div>

      <section className="card space-y-3" aria-label="Provider validation">
        <button className="btn-primary w-full sm:w-auto min-h-[44px]" disabled={validating || loading || loadError} onClick={validate}>{validating ? 'Validating configured providers…' : 'Validate All Configured Providers'}</button>
        <label className="flex items-start gap-2 text-sm text-gray-700 min-h-[44px] cursor-pointer"><input type="checkbox" checked={includeFreeGeneration} disabled={validating} onChange={e => setIncludeFreeGeneration(e.target.checked)} className="mt-1" />Include one tiny generation per provider when zero-cost inference is established</label>
        <p className="text-xs text-gray-600">This check skips paid inference and preserves previous generation evidence. It does not generate with OpenRouter.</p>
        <p role="status" className="text-sm text-gray-700">{validating ? 'Running sequential checks; you can wait here for the complete matrix.' : validation ? 'Validation completed. Missing keys are needs-setup entries.' : ''}</p>
        {validationError && <p role="alert" className="text-red-700">{validationError}</p>}
        {validation && <div className="overflow-x-auto" tabIndex={0} aria-label="Provider validation matrix"><table className="text-xs w-full text-left"><caption className="text-left py-2">Local validation — {new Date(validation.completedAt).toLocaleString()}</caption><thead><tr>{['Provider','Configured','Authentication','Discovery','Metadata','Models','Generation','Usage','Persistence','Quota','Overall','Get key / Setup'].map(label => <th key={label} scope="col" className="p-2">{label}</th>)}</tr></thead><tbody>{validation.providers.flatMap(provider => provider.keys.length ? provider.keys.map((key, index) => <tr key={key.keyId} className="border-t"><th scope="row" className="p-2">{provider.providerName}{provider.keys.length > 1 ? ' — key '+(index+1) : ''}</th><td className="p-2">Yes</td><td className="p-2">{key.authentication}</td><td className="p-2">{key.discovery}</td><td className="p-2">{key.metadata}</td><td className="p-2">{key.modelCount}</td><td className="p-2" title={key.reason}>{key.generation}</td><td className="p-2">{key.observedUsage}</td><td className="p-2">{key.persistence}</td><td className="p-2">{key.quota}</td><td className="p-2">{key.overall}</td><td className="p-2">{provider.onboarding?.apiKeyUrl && <a href={provider.onboarding.apiKeyUrl} target="_blank" rel="noopener noreferrer" className="text-primary-700">Official setup</a>}</td></tr>) : [<tr key={provider.providerId} className="border-t"><th scope="row" className="p-2">{provider.providerName}</th><td className="p-2">No</td><td className="p-2" colSpan={9}>NOT CONFIGURED — generation skipped, no credential</td><td className="p-2">{provider.onboarding?.apiKeyUrl ? <a href={provider.onboarding.apiKeyUrl} target="_blank" rel="noopener noreferrer" className="text-primary-700">Get API Key / Setup</a> : 'Service owner setup'}</td></tr>])}</tbody></table></div>}
      </section>

      {loadError && <div className="card space-y-3">
        <p role="alert" className="text-sm text-red-700">Could not load the provider catalog. Check that the local API Tester server is running.</p>
        <button className="btn-secondary min-h-[44px]" onClick={load}>Retry loading providers</button>
      </div>}
      {loading && <p role="status" className="text-sm text-gray-600">Loading providers…</p>}
      {!loading && !loadError && <>
      {/* Filters */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <input
          type="text"
          placeholder="Search providers..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className="input-field sm:max-w-sm"
        />
        <div className="flex flex-wrap gap-2">
          <button onClick={() => setFilterCategory("all")} className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${filterCategory === "all" ? "bg-primary-600 text-white" : "bg-gray-100 text-gray-600 hover:bg-gray-200"}`}>
            All
          </button>
          {categories.map((cat) => (
            <button key={cat} onClick={() => setFilterCategory(cat)} className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${filterCategory === cat ? "bg-primary-600 text-white" : "bg-gray-100 text-gray-600 hover:bg-gray-200"}`}>
              {cat.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())}
            </button>
          ))}
        </div>
      </div>

      {[true, false].map(configured => <section key={String(configured)} className="space-y-3">
      <h2 className="text-lg font-semibold text-gray-900">{configured ? "Configured providers" : "Needs setup"}</h2>
      <div className="grid gap-4 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3">
        {filtered.filter(provider => (provider.savedKeys > 0) === configured).map((provider) => {
          const status = statusByProvider[provider.id] || "not_configured";
          return (
            <div key={provider.id} className="card hover:shadow-md transition-shadow">
              <div className="flex items-start gap-3">
                <ProviderIcon providerId={provider.id} size="lg" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <h3 className="font-semibold text-gray-900 truncate">{provider.name}</h3>
                    {status === "operational" ? (
                      <CheckCircle2 className="h-4 w-4 text-green-500 flex-shrink-0" />
                    ) : status === "not_configured" ? null : (
                      <AlertTriangle className="h-4 w-4 text-yellow-500 flex-shrink-0" />
                    )}
                  </div>
                  <p className="text-xs text-gray-500 truncate">{provider.description}</p>
                  <p className="text-[10px] text-gray-400 font-mono truncate">{provider.id}</p>
                </div>
              </div>

              <div className="mt-4 flex flex-wrap gap-2 text-xs">
                <span className="badge-neutral">{provider.category.replace(/-/g, " ")}</span>
                <span className="badge-neutral" title="Integration support level (truthful: only a small set is verified by contract tests)">
                  {SUPPORT_LEVEL_LABELS[provider.supportLevel] ?? provider.supportLevel}
                </span>
                {provider.isOpenAICompatible && (
                  <span className="badge-info">OpenAI Compatible</span>
                )}
                {provider.savedKeys > 0 && (
                  <span className="badge-success flex items-center gap-1">
                    <Key className="h-3 w-3" /> {provider.savedKeys} key{provider.savedKeys !== 1 ? "s" : ""}
                  </span>
                )}
              </div>

              <ProviderOnboarding provider={provider} />
              <div className="mt-3 flex flex-wrap gap-2 items-center justify-between">
                {status === "not_configured" ? <span className="badge-neutral">NOT CONFIGURED</span> : <StatusBadge status={status} />}
                <div className="flex items-center gap-3">
                  {provider.docsUrl && (
                    <a href={provider.docsUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 text-xs text-primary-600 hover:text-primary-700">
                      <BookOpen className="h-3 w-3" /> Docs
                    </a>
                  )}
                  {provider.website && (
                    <a href={provider.website} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 text-xs text-primary-600 hover:text-primary-700">
                      <ExternalLink className="h-3 w-3" /> Website
                    </a>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div></section>)}

      {filtered.length === 0 && (
        <div className="card flex flex-col items-center justify-center py-12 text-center">
          <p className="text-sm text-gray-500">No providers found matching your criteria</p>
        </div>
      )}

      <p className="text-xs text-center text-gray-500">
        {filtered.length} providers shown - Connect API keys to enable testing
      </p>
      </>}
    </div>
  );
}
