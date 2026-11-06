import { ODataService } from '../types/sap-types.js';

/** Restrict catalogue-provided links to the configured backend and OData path. */
export function localODataUrl(value: string, backend: string, base?: string): string {
  const root = new URL(backend);
  const url = new URL(value, base ? new URL(base, root) : root);
  if (
    url.origin !== root.origin ||
    url.username ||
    url.password ||
    url.hash ||
    !/^\/sap\/opu\/odata(?:4)?\//.test(url.pathname)
  ) {
    throw new Error('Catalogue link is outside the configured OData backend');
  }
  for (const name of [...url.searchParams.keys()]) {
    if (name.toLowerCase() === 'sap-client') url.searchParams.delete(name);
  }
  return url.pathname + url.search;
}

export function metadataUrl(serviceUrl: string): string {
  const url = new URL(serviceUrl, 'https://odata.invalid');
  url.pathname = `${url.pathname.replace(/\/$/, '')}/$metadata`;
  return url.pathname + url.search;
}

export function odataEntityUrl(serviceUrl: string, entityPath: string): string {
  const url = new URL(serviceUrl, 'https://odata.invalid');
  url.pathname = `${url.pathname.replace(/\/$/, '')}/${entityPath}`;
  return url.pathname + url.search;
}

function candidateName(service: ODataService): string {
  return (service.technicalName || service.id)
    .toUpperCase()
    .replace(/_\d{4}$/, '')
    .replace(/_(?:SRV|CDS)$/, '')
    .replace(/[^A-Z0-9]/g, '');
}

export function findODataPairCandidates(services: ODataService[]) {
  return services
    .filter(s => s.odataVersion === 'v2')
    .flatMap(v2 =>
      services
        .filter(v4 => v4.odataVersion === 'v4' && candidateName(v4) === candidateName(v2))
        .map(v4 => ({
          v2ServiceId: v2.id,
          v4ServiceId: v4.id,
          reason: 'Similar technical names; equivalence is not confirmed',
        }))
    );
}

/** Compare available schemas, never infer business equivalence or remove a service. */
export function compareODataServices(v2: ODataService, v4: ODataService) {
  if (v2.odataVersion !== 'v2' || v4.odataVersion !== 'v4') {
    throw new Error('Select one V2 service and one V4 service');
  }
  const loaded = !!v2.metadata?.entityTypes.length && !!v4.metadata?.entityTypes.length;
  const signature = (service: ODataService) =>
    JSON.stringify(
      (service.metadata?.entityTypes || [])
        .map(entity => ({
          entitySet: entity.entitySet,
          keys: [...entity.keys].sort(),
          properties: entity.properties
            .map(p => ({
              name: p.name,
              type: p.type,
              nullable: p.nullable,
              maxLength: p.maxLength,
            }))
            .sort((a, b) => a.name.localeCompare(b.name)),
          navigation: entity.navigationProperties
            .map(n => ({
              name: n.name,
              target: n.type.split('.').pop(),
              multiplicity: n.multiplicity,
            }))
            .sort((a, b) => a.name.localeCompare(b.name)),
        }))
        .sort((a, b) => String(a.entitySet).localeCompare(String(b.entitySet)))
    );
  return {
    v2ServiceId: v2.id,
    v4ServiceId: v4.id,
    metadataAvailable: loaded,
    structuralMatch: loaded ? signature(v2) === signature(v4) : null,
    businessEquivalence: 'unconfirmed',
    automaticReplacement: false,
    explanation:
      'Compare service definitions/bindings and required read behavior before preferring V4.',
    services: [v2, v4].map(service => ({
      id: service.id,
      odataVersion: service.odataVersion,
      url: service.url,
      technicalName: service.technicalName,
      entities:
        service.metadata?.entityTypes.map(e => ({
          entitySet: e.entitySet,
          name: e.name,
          keys: e.keys,
          properties: e.properties,
          navigation: e.navigationProperties,
        })) || [],
    })),
  };
}
