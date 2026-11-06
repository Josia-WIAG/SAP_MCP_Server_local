import fs from 'node:fs';
import { z } from 'zod';
import { EntityType, ODataService } from '../types/sap-types.js';
import { compareODataServices, findODataPairCandidates } from './odata-service-comparison.js';

const readScopeSchema = z.object({
  v2EntitySet: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
  v4EntitySet: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
  fields: z.array(z.string()).min(1),
  filter: z.string().optional(),
  orderBy: z.string().optional(),
  maxTop: z.number().int().min(1).max(1000),
});
const ruleSchema = z
  .object({
    v2ServiceId: z.string().min(1),
    v4ServiceId: z.string().min(1),
    confirmed: z.literal(true),
    scope: z.enum(['read', 'service']),
    evidence: z.string().min(1),
    readScopes: z.array(readScopeSchema).default([]),
  })
  .refine(
    rule => rule.scope === 'service' || rule.readScopes.length > 0,
    'Read equivalence requires an explicitly confirmed read scope'
  );
export type ODataPreferenceRule = z.infer<typeof ruleSchema>;

export function loadODataPreferences(
  file = process.env.ODATA_EQUIVALENCE_FILE
): ODataPreferenceRule[] {
  if (!file) return [];
  const rules = z
    .object({ pairs: z.array(ruleSchema) })
    .parse(JSON.parse(fs.readFileSync(file, 'utf8'))).pairs;
  const used = new Set<string>();
  for (const rule of rules) {
    for (const id of [rule.v2ServiceId, rule.v4ServiceId]) {
      if (used.has(id)) throw new Error('Ambiguous OData equivalence configuration');
      used.add(id);
    }
  }
  return rules;
}

/** Collapse only explicitly confirmed whole-service pairs, not similar names or partial scopes. */
export function preferenceGroups(
  services: ODataService[],
  rules: ODataPreferenceRule[]
): ODataService[][] {
  const groups: ODataService[][] = [];
  const consumed = new Set<string>();
  for (const service of services) {
    if (consumed.has(service.id)) continue;
    const rule = rules.find(
      r => r.scope === 'service' && [r.v2ServiceId, r.v4ServiceId].includes(service.id)
    );
    const v2 = rule && services.find(s => s.id === rule.v2ServiceId && s.odataVersion === 'v2');
    const v4 = rule && services.find(s => s.id === rule.v4ServiceId && s.odataVersion === 'v4');
    const group = v2 && v4 ? [v4, v2] : [service];
    groups.push(group);
    group.forEach(s => consumed.add(s.id));
  }
  return groups;
}

export function selectPreferredGroup(group: ODataService[]): ODataService {
  const [preferred, fallback] = group;
  if (!fallback) return preferred;
  if (preferred.metadata?.entityTypes.length) {
    return { ...preferred, fallbackService: fallback };
  }
  return fallback;
}

function allServices(services: ODataService[]): ODataService[] {
  return services.flatMap(service =>
    service.fallbackService ? [service, service.fallbackService] : [service]
  );
}

export function findODataService(services: ODataService[], id: string): ODataService | undefined {
  return allServices(services).find(service => service.id === id);
}

function compatibleEntities(v2: EntityType, v4: EntityType, fields: string[]): boolean {
  if (
    JSON.stringify([...v2.keys].sort()) !== JSON.stringify([...v4.keys].sort()) ||
    !v2.keys.length
  )
    return false;
  return fields.every(name => {
    const left = v2.properties.find(p => p.name === name),
      right = v4.properties.find(p => p.name === name);
    return !!left && !!right && left.type === right.type;
  });
}

export function preferenceStatus(services: ODataService[], rules: ODataPreferenceRule[]) {
  const available = allServices(services);
  return rules.map(rule => {
    const v2 = available.find(s => s.id === rule.v2ServiceId && s.odataVersion === 'v2');
    const v4 = available.find(s => s.id === rule.v4ServiceId && s.odataVersion === 'v4');
    return {
      ...rule,
      v2Loaded: !!v2?.metadata?.entityTypes.length,
      v4Loaded: !!v4?.metadata?.entityTypes.length,
      activeReadScopes: rule.readScopes.filter(scope => {
        const left = v2?.metadata?.entityTypes.find(e => e.entitySet === scope.v2EntitySet);
        const right = v4?.metadata?.entityTypes.find(e => e.entitySet === scope.v4EntitySet);
        return !!left && !!right && compatibleEntities(left, right, scope.fields);
      }),
    };
  });
}

export function assessODataPairs(services: ODataService[], rules: ODataPreferenceRule[]) {
  const available = allServices(services);
  const candidates = [...findODataPairCandidates(available), ...rules];
  const seen = new Set<string>();
  const preferences = preferenceStatus(services, rules);
  return candidates.flatMap(pair => {
    const key = `${pair.v2ServiceId}\n${pair.v4ServiceId}`;
    if (seen.has(key)) return [];
    seen.add(key);
    const v2 = available.find(s => s.id === pair.v2ServiceId && s.odataVersion === 'v2');
    const v4 = available.find(s => s.id === pair.v4ServiceId && s.odataVersion === 'v4');
    if (!v2 || !v4) return [];
    const comparison = compareODataServices(v2, v4);
    const preference = preferences.find(p => p.v2ServiceId === v2.id && p.v4ServiceId === v4.id);
    return [
      {
        v2ServiceId: v2.id,
        v4ServiceId: v4.id,
        metadataAvailable: comparison.metadataAvailable,
        structuralMatch: comparison.structuralMatch,
        confirmedScope: preference?.scope || null,
        decision:
          preference?.v4Loaded && preference.scope === 'service'
            ? 'prefer_v4_with_v2_fallback'
            : preference?.activeReadScopes.length
              ? 'prefer_v4_only_for_confirmed_read_scopes'
              : 'keep_both_unconfirmed_or_unavailable',
      },
    ];
  });
}

export function resolveReadPreference(
  services: ODataService[],
  rules: ODataPreferenceRule[],
  requested: ODataService,
  entity: EntityType,
  query: Record<string, unknown>,
  parameters: Record<string, unknown>
) {
  const rule = rules.find(r => [r.v2ServiceId, r.v4ServiceId].includes(requested.id));
  if (!rule) return undefined;
  const available = allServices(services);
  const v2 = available.find(s => s.id === rule.v2ServiceId && s.odataVersion === 'v2');
  const v4 = available.find(s => s.id === rule.v4ServiceId && s.odataVersion === 'v4');
  if (!v2?.metadata?.entityTypes.length || !v4?.metadata?.entityTypes.length) return undefined;
  let left: EntityType | undefined, right: EntityType | undefined;
  if (rule.scope === 'service') {
    left = v2.metadata.entityTypes.find(e => e.entitySet === entity.entitySet);
    right = v4.metadata.entityTypes.find(e => e.entitySet === entity.entitySet);
  } else {
    if (
      Object.keys(parameters).some(k => !['session_id', 'auth_session_id'].includes(k)) ||
      query.$expand !== undefined ||
      (query.$skip !== undefined && query.$skip !== 0) ||
      typeof query.$select !== 'string' ||
      typeof query.$top !== 'number' ||
      !Number.isSafeInteger(query.$top)
    )
      return undefined;
    const selected = query.$select.split(',').map(field => field.trim());
    const scope = rule.readScopes.find(
      s =>
        (requested.odataVersion === 'v2' ? s.v2EntitySet : s.v4EntitySet) === entity.entitySet &&
        selected.length > 0 &&
        selected.every(field => s.fields.includes(field)) &&
        query.$filter === s.filter &&
        query.$orderby === s.orderBy &&
        (query.$top as number) > 0 &&
        (query.$top as number) <= s.maxTop
    );
    if (!scope) return undefined;
    left = v2.metadata.entityTypes.find(e => e.entitySet === scope.v2EntitySet);
    right = v4.metadata.entityTypes.find(e => e.entitySet === scope.v4EntitySet);
    if (!left || !right || !compatibleEntities(left, right, scope.fields)) return undefined;
  }
  if (!left || !right) return undefined;
  return { preferred: { service: v4, entity: right }, fallback: { service: v2, entity: left } };
}

/** Retry only a read; the caller never uses this helper for writes or deletes. */
export async function executePreferredRead<T>(
  preferred: () => Promise<T>,
  fallback: () => Promise<T>,
  onFallback: () => void
): Promise<T> {
  try {
    return await preferred();
  } catch {
    onFallback();
    return await fallback();
  }
}
