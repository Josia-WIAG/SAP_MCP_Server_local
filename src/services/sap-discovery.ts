import { executeHttpRequest } from '@sap-cloud-sdk/http-client';
import { SAPClient } from './sap-client.js';
import { Logger } from '../utils/logger.js';
import { Config } from '../utils/config.js';
import { ODataService, EntityType, ServiceMetadata } from '../types/sap-types.js';

import { JSDOM } from 'jsdom';
import { HttpDestination } from '@sap-cloud-sdk/connectivity';
import { localODataUrl, metadataUrl } from '../utils/odata-service-comparison.js';
import { ODataPreferenceRule, preferenceGroups, preferenceStatus, findODataService, assessODataPairs } from '../utils/odata-preferences.js';
import { assertAllowedODataRequest } from '../utils/odata-access.js';

interface CataloguePage {
  value?: unknown[];
  d?: { results?: unknown[]; __next?: unknown };
  '@odata.nextLink'?: unknown;
}

interface V4CatalogueGroup {
  DefaultSystem?: { Services: unknown[]; 'Services@odata.nextLink'?: string };
}

export class SAPDiscoveryService {
  private availableServices: ODataService[] = [];
  private metadataTasks = new Map<ODataService, Promise<ServiceMetadata>>();
  private activeMetadataRequests = 0;
  private metadataWaiters: Array<() => void> = [];
  private catalogueStatus: Record<'v2' | 'v4', {
    status: 'not_checked' | 'running' | 'ok' | 'error'; serviceCount: number;
    httpStatus?: number; errorCode?: string;
  }> = {
    v2: { status: 'not_checked', serviceCount: 0 },
    v4: { status: 'not_checked', serviceCount: 0 },
  };
  private diagnostics = { running: false, completed: false, filteredCount: 0,
    selectedCount: 0, processedCount: 0, metadataFailures: [] as string[], preferences: [] as ReturnType<typeof preferenceStatus>, pairChecks: [] as ReturnType<typeof assessODataPairs> };

  getDiagnostics() {
    const rules = this.config.get<ODataPreferenceRule[]>('odata.equivalenceRules', []);
    return structuredClone({ ...this.diagnostics, catalogues: this.catalogueStatus,
      metadataMode: 'on-demand', pendingMetadataRequests: this.metadataTasks.size,
      preferences: preferenceStatus(this.availableServices, rules),
      pairChecks: assessODataPairs(this.availableServices, rules) });
  }

  /** Only the filtered, limited catalogue is eligible for metadata and data access. */
  setAvailableServices(services: ODataService[]): void {
    this.availableServices = services;
  }

  getAllowedService(id: string): ODataService {
    const service = findODataService(this.availableServices, id);
    if (!service || !this.config.isServiceAllowed(service.id,
      service.technicalName ? [service.technicalName] : [])) {
      throw new Error('Service is not available under the configured filters and limit');
    }
    return service;
  }

  assertRequestAllowed(url: string): void {
    const services = this.availableServices.flatMap(s => s.fallbackService ? [s, s.fallbackService] : [s]);
    assertAllowedODataRequest(url, services.filter(s => {
      try { return this.getAllowedService(s.id) === s; } catch { return false; }
    }));
  }

  /** Shared in-memory cache; concurrent callers share one request per service. */
  async ensureMetadata(id: string): Promise<ODataService> {
    const service = this.getAllowedService(id);
    if (service.metadata) return service;
    let task = this.metadataTasks.get(service);
    if (!task) {
      task = (async () => {
        if (this.activeMetadataRequests >= this.config.get('odata.metadataConcurrency', 4)) {
          await new Promise<void>(resolve => this.metadataWaiters.push(resolve));
        } else {
          this.activeMetadataRequests++;
        }
        try {
          if (this.getAllowedService(id) !== service) throw new Error('Service catalogue changed');
          const metadata = await this.getServiceMetadata(service);
          if (this.getAllowedService(id) !== service) throw new Error('Service catalogue changed');
          service.metadata = metadata;
          this.diagnostics.metadataFailures = this.diagnostics.metadataFailures.filter(failed => failed !== id);
          return metadata;
        } catch (error) {
          if (!this.diagnostics.metadataFailures.includes(id)) this.diagnostics.metadataFailures.push(id);
          throw error;
        } finally {
          this.diagnostics.processedCount++;
          const next = this.metadataWaiters.shift();
          if (next) next(); else this.activeMetadataRequests--;
        }
      })();
      this.metadataTasks.set(service, task);
      void task.finally(() => this.metadataTasks.delete(service)).catch(() => {});
    }
    await task;
    if (this.getAllowedService(id) !== service) throw new Error('Service catalogue changed');
    return service;
  }
  private catalogEndpoints = [
    '/sap/opu/odata4/iwfnd/config/default/iwfnd/catalog/0002/ServiceGroups?$expand=DefaultSystem($expand=Services)',
    '/sap/opu/odata/sap/$metadata',
  ];

  constructor(
    private sapClient: SAPClient,
    private logger: Logger,
    private config: Config
  ) {}

  async discoverAllServices(serviceSelectors: string[] = []): Promise<ODataService[]> {
    const services: ODataService[] = [];
    if (this.diagnostics.running) throw new Error('Discovery is already running');
    this.diagnostics = { running: true, completed: false, filteredCount: 0,
      selectedCount: 0, processedCount: 0, metadataFailures: [], preferences: [], pairChecks: [] };

    try {
      // Log current filtering configuration
      const filterConfig = this.config.getServiceFilterConfig();
      this.logger.info('OData service discovery configuration:', filterConfig);

      const [v2Services, v4Services] = await Promise.all([
        this.discoverV2Services(), this.discoverV4Services(),
      ]);
      if (this.catalogueStatus.v2.status === 'error' && this.catalogueStatus.v4.status === 'error') {
        throw new Error('Neither OData catalogue could be read; inspect the catalogue diagnostics');
      }
      services.push(...v2Services, ...v4Services);

      // Apply service filtering based on configuration
      const filteredServices = this.filterServices(services);
      this.diagnostics.filteredCount = filteredServices.length;
      this.logger.info(
        `Discovered ${services.length} total services, ${filteredServices.length} match the filter criteria`
      );

      // Apply maximum service limit
      const maxServices = this.config.getMaxServices();
      const selectedServices = serviceSelectors.length
        ? filteredServices.filter(service => serviceSelectors.some(selector =>
          [service.id, service.technicalName, service.serviceGroup].includes(selector)))
        : filteredServices;
      const rules = this.config.get<ODataPreferenceRule[]>('odata.equivalenceRules', []);
      const groups = preferenceGroups(selectedServices, rules);
      const limitedGroups = groups.slice(0, maxServices);
      this.diagnostics.selectedCount = limitedGroups.length;

      if (groups.length > maxServices) {
        this.logger.warn(
          `Service discovery limited to ${maxServices} services after confirmed pair selection. ${groups.length - maxServices} groups were excluded.`
        );
      }

      // Publish catalogue entries immediately. Metadata is fetched only by an explicit consumer.
      const limitedServices = limitedGroups.map(([preferred, fallback]) =>
        fallback ? { ...preferred, fallbackService: fallback } : preferred);
      this.setAvailableServices(limitedServices);

      this.logger.info(`Successfully initialized ${limitedServices.length} OData services`);
      this.diagnostics.completed = true;
      return limitedServices;
    } catch (error) {
      this.logger.error('Service discovery failed:', error);
      throw error;
    } finally {
      this.diagnostics.running = false;
    }
  }

  /**
   * Filter services based on configuration patterns
   */
  private filterServices(services: ODataService[]): ODataService[] {
    const allowAll = this.config.get('odata.allowAllServices', false);

    if (allowAll) {
      this.logger.info('All services allowed - no filtering applied');
      return services;
    }

    const filteredServices = services.filter(service => {
      const isAllowed = this.config.isServiceAllowed(service.id, service.technicalName ? [service.technicalName] : []);
      if (isAllowed) {
        this.logger.debug(`Service included: ${service.id}`);
      }
      return isAllowed;
    });

    return filteredServices;
  }

  private async discoverV4Services(): Promise<ODataService[]> {
    this.catalogueStatus.v4 = { status: 'running', serviceCount: 0 };
    try {
      const destination = await this.sapClient.getDestination({
        type: 'design-time',
        operation: 'discovery',
      });

      const services: ODataService[] = [];
      for (const page of await this.readCataloguePages(destination, this.catalogEndpoints[0], 'v4')) {
        for (const group of (page as CataloguePage).value || []) {
          const system = (group as V4CatalogueGroup).DefaultSystem;
          const next = system?.['Services@odata.nextLink'];
          if (next && system) {
            for (const extra of await this.readCataloguePages(destination, next, 'v4', this.catalogEndpoints[0])) {
              system.Services.push(...((extra as CataloguePage).value || []));
            }
          }
        }
        services.push(...this.parseV4CatalogResponse(page, destination.url));
      }
      const unique = [...new Map(services.map(service => [service.id, service])).values()];
      this.catalogueStatus.v4 = { status: 'ok', serviceCount: unique.length, httpStatus: 200 };
      return unique;
    } catch (error) {
      this.recordCatalogueError('v4', error);
      this.logger.warn('V4 service discovery failed:', error);
      return [];
    }
  }

  private async discoverV2Services(): Promise<ODataService[]> {
    this.catalogueStatus.v2 = { status: 'running', serviceCount: 0 };
    try {
      const destination = await this.sapClient.getDestination({
        type: 'design-time',
        operation: 'discovery',
      });

      const services: ODataService[] = [];
      for (const page of await this.readCataloguePages(destination,
        '/sap/opu/odata/IWFND/CATALOGSERVICE;v=2/ServiceCollection', 'v2')) {
        services.push(...this.parseV2CatalogResponse(page));
      }
      const unique = [...new Map(services.map(service => [service.id, service])).values()];
      this.catalogueStatus.v2 = { status: 'ok', serviceCount: unique.length, httpStatus: 200 };
      return unique;
    } catch (error) {
      this.recordCatalogueError('v2', error);
      this.logger.error('V2 service discovery failed:', error);
      return [];
    }
  }

  private async readCataloguePages(destination: HttpDestination, initial: string,
    version: 'v2' | 'v4', base?: string): Promise<unknown[]> {
    const pages: unknown[] = [];
    const visited = new Set<string>();
    let next: string | undefined = localODataUrl(initial, destination.url, base);
    while (next) {
      if (visited.has(next) || visited.size >= 1000) throw new Error('Invalid catalogue pagination');
      visited.add(next);
      const response: { data: CataloguePage } = await executeHttpRequest(destination, { method: 'GET', url: next,
        timeout: this.config.get('request.timeout', 30000), headers: { Accept: 'application/json' } });
      const data = response.data;
      if (version === 'v4' ? !Array.isArray(data?.value) : !Array.isArray(data?.d?.results)) {
        throw new Error('Unexpected catalogue response shape');
      }
      pages.push(data);
      const link: unknown = version === 'v4' ? data['@odata.nextLink'] : data.d?.__next;
      if (link !== undefined && typeof link !== 'string') throw new Error('Invalid catalogue continuation link');
      next = link ? localODataUrl(link as string, destination.url, next) : undefined;
    }
    return pages;
  }

  private recordCatalogueError(version: 'v2' | 'v4', error: unknown): void {
    const pending: unknown[] = [error]; const seen = new Set<object>();
    this.catalogueStatus[version] = { status: 'error', serviceCount: 0 };
    while (pending.length) {
      const current = pending.pop();
      if (!current || typeof current !== 'object' || seen.has(current)) continue;
      seen.add(current);
      const details = current as { response?: { status?: unknown }; code?: unknown; cause?: unknown; rootCause?: unknown };
      if (typeof details.response?.status === 'number') this.catalogueStatus[version].httpStatus = details.response.status;
      if (typeof details.code === 'string' && /^[A-Z_0-9]+$/.test(details.code)) this.catalogueStatus[version].errorCode = details.code;
      pending.push(details.cause, details.rootCause);
    }
  }

  private parseV4CatalogResponse(catalogData: unknown, backendUrl: string): ODataService[] {
    interface Service {
      ServiceId: string;
      ServiceVersion?: string;
      Title?: string;
      Description?: string;
      ServiceUrl: string;
      RepositoryId?: string;
    }
    interface ServiceGroup {
      GroupId: string;
      DefaultSystem?: { SystemAlias?: string; Services?: Service[] };
    }
    const services: ODataService[] = [];
    const value = (catalogData as { value?: ServiceGroup[] }).value;
    if (value) {
      value.forEach(serviceGroup => {
        if (serviceGroup.DefaultSystem?.Services) {
          serviceGroup.DefaultSystem.Services.forEach(service => {
            if (!service.ServiceUrl || !service.ServiceId || !serviceGroup.GroupId) {
              throw new Error('V4 catalogue entry lacks service identity or ServiceUrl');
            }
            const url = localODataUrl(service.ServiceUrl, backendUrl);
            services.push({
              id: `v4:${[serviceGroup.GroupId, serviceGroup.DefaultSystem?.SystemAlias || 'default',
                service.RepositoryId || 'default', service.ServiceId, service.ServiceVersion || '0001']
                .map(encodeURIComponent).join(':')}`,
              technicalName: service.ServiceId,
              serviceGroup: serviceGroup.GroupId,
              systemAlias: serviceGroup.DefaultSystem?.SystemAlias,
              repositoryId: service.RepositoryId,
              version: service.ServiceVersion || '0001',
              title: service.Title || service.ServiceId,
              description: service.Description || `OData service ${service.ServiceId}`,
              odataVersion: 'v4',
              url,
              metadataUrl: metadataUrl(url),
              entitySets: [],
              metadata: null,
            });
          });
        }
      });
    }
    return services;
  }

  private parseV2CatalogResponse(catalogData: unknown): ODataService[] {
    interface V2Service {
      ID: string;
      TechnicalServiceVersion?: string;
      Title?: string;
      Description?: string;
      ServiceUrl: string;
      TechnicalServiceName: string;
    }
    const services: ODataService[] = [];
    const results = (catalogData as { d?: { results?: V2Service[] } }).d?.results;
    if (results) {
      results.forEach(service => {
        const baseURL = `/sap/opu/odata/${service.ServiceUrl.split('/sap/opu/odata/')[1]}${service.TechnicalServiceName.includes('TASKPROCESSING') && Number(service.TechnicalServiceVersion) > 1 ? `;mo` : ``}/`;
        services.push({
          id: service.ID,
          technicalName: service.TechnicalServiceName,
          version: service.TechnicalServiceVersion || '0001',
          title: service.Title || service.ID,
          description: service.Description || `OData service ${service.ID}`,
          odataVersion: 'v2',
          url: baseURL,
          metadataUrl: `${baseURL}$metadata`,
          entitySets: [],
          metadata: null,
        });
      });
    }
    return services;
  }

  private async getServiceMetadata(service: ODataService): Promise<ServiceMetadata> {
    try {
      this.assertRequestAllowed(service.metadataUrl);
      const destination = await this.sapClient.getDestination({
        type: 'design-time',
        operation: 'discovery',
      });

      const response = await executeHttpRequest(destination, {
        maxRedirects: 0,
        method: 'GET',
        url: service.metadataUrl,
        timeout: this.config.get('odata.metadataTimeout', 60000),
        headers: {
          Accept: 'application/xml',
        },
      });
      return this.parseMetadata(response.data, service.odataVersion);
    } catch (error) {
      this.logger.error(`Failed to get metadata for service ${service.id}:`, error);
      throw error;
    }
  }

  private parseMetadata(metadataXml: string, odataVersion: string): ServiceMetadata {
    const dom = new JSDOM(metadataXml, { contentType: 'text/xml' });
    const xmlDoc = dom.window.document;
    try {
      const entitySets = this.extractEntitySets(xmlDoc);
      const entityTypes = this.extractEntityTypes(xmlDoc, entitySets);
      return {
        entityTypes,
        entitySets,
        version: odataVersion,
        namespace: this.extractNamespace(xmlDoc),
      };
    } finally {
      dom.window.close();
    }
  }

  private extractEntityTypes(
    xmlDoc: Document,
    entitySets: Array<{ [key: string]: string | null }>
  ): EntityType[] {
    const entityTypes: EntityType[] = [];
    const nodes = Array.from(xmlDoc.getElementsByTagNameNS('*', 'EntityType'));

    nodes.forEach((node: Element) => {
      const namespace = node.parentElement?.getAttribute('Namespace') || '';
      const entitySet = entitySets.find(
        entitySet => this.resolveQualifiedName(xmlDoc, entitySet.entitytype) === `${namespace}.${node.getAttribute('Name')}`
      );
      const entityType: EntityType = {
        name: node.getAttribute('Name') || '',
        namespace,
        entitySet: entitySet?.name,
        creatable: entitySet?.creatable?.toLowerCase() === 'true',
        updatable: entitySet?.updatable?.toLowerCase() === 'true',
        deletable: entitySet?.deletable?.toLowerCase() === 'true',
        addressable: entitySet?.addressable?.toLowerCase() !== 'false',
        isParameterEntity:
          node.getAttributeNS('http://www.sap.com/Protocols/SAPData', 'semantics') === 'parameters',
        properties: [],
        navigationProperties: [],
        keys: [],
      };

      // Extract properties
      const propNodes = Array.from(node.getElementsByTagNameNS('*', 'Property'));
      propNodes.forEach((propNode: Element) => {
        entityType.properties.push({
          name: propNode.getAttribute('Name') || '',
          type: this.resolveQualifiedName(xmlDoc, propNode.getAttribute('Type')),
          nullable: propNode.getAttribute('Nullable') !== 'false',
          maxLength: propNode.getAttribute('MaxLength') ?? undefined,
        });
      });

      // Extract keys
      const keyNodes = Array.from(node.getElementsByTagNameNS('*', 'PropertyRef'));
      keyNodes.forEach((keyNode: Element) => {
        entityType.keys.push(keyNode.getAttribute('Name') || '');
      });

      for (const navigation of Array.from(node.getElementsByTagNameNS('*', 'NavigationProperty'))) {
        const relationship = navigation.getAttribute('Relationship');
        const association = Array.from(xmlDoc.getElementsByTagNameNS('*', 'Association')).find(
          candidate => this.resolveQualifiedName(xmlDoc, relationship) ===
            `${candidate.parentElement?.getAttribute('Namespace')}.${candidate.getAttribute('Name')}`
        );
        const end = association && Array.from(association.getElementsByTagNameNS('*', 'End')).find(
          candidate => candidate.getAttribute('Role') === navigation.getAttribute('ToRole')
        );
        const directType = navigation.getAttribute('Type');
        const targetType = end?.getAttribute('Type') || directType?.replace(/^Collection\((.*)\)$/, '$1');
        const multiplicity = end?.getAttribute('Multiplicity') ||
          (directType?.startsWith('Collection(') ? '*' : navigation.getAttribute('Nullable') === 'false' ? '1' : '0..1');
        if (targetType) {
          entityType.navigationProperties.push({
            name: navigation.getAttribute('Name') || '',
            type: this.resolveQualifiedName(xmlDoc, targetType),
            multiplicity: multiplicity as '1' | '0..1' | '*',
          });
        }
      }

      entityTypes.push(entityType);
    });

    return entityTypes;
  }

  private extractEntitySets(xmlDoc: Document): Array<{ [key: string]: string | null }> {
    const entitySets: Array<{ [key: string]: string | null }> = [];
    const nodes = Array.from(xmlDoc.getElementsByTagNameNS('*', 'EntitySet'));

    nodes.forEach((node: Element) => {
      const entityset: { [key: string]: string | null } = {};
      [
        'Name',
        'EntityType',
        'sap:creatable',
        'sap:updatable',
        'sap:deletable',
        'sap:pageable',
        'sap:addressable',
        'sap:content-version',
      ].forEach(attr => {
        const [namespace, name] = attr.split(':');
        entityset[(name || namespace).toLowerCase()] = namespace === 'sap'
          ? node.getAttributeNS('http://www.sap.com/Protocols/SAPData', name)
          : node.getAttribute(attr);
      });
      if (entityset.name) {
        entitySets.push(entityset);
      }
    });

    return entitySets;
  }

  private extractNamespace(xmlDoc: Document): string {
    const schemaNode = xmlDoc.getElementsByTagNameNS('*', 'Schema')[0];
    return schemaNode?.getAttribute('Namespace') || '';
  }

  private resolveQualifiedName(xmlDoc: Document, value: string | null | undefined): string {
    if (!value) return '';
    const dot = value.indexOf('.');
    if (dot < 0) return value;
    const alias = value.slice(0, dot);
    for (const node of [...Array.from(xmlDoc.getElementsByTagNameNS('*', 'Schema')),
      ...Array.from(xmlDoc.getElementsByTagNameNS('*', 'Include'))]) {
      if (node.getAttribute('Alias') === alias && node.getAttribute('Namespace')) {
        return `${node.getAttribute('Namespace')}${value.slice(dot)}`;
      }
    }
    return value;
  }
}
