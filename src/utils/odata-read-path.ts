import { EntityType, ODataService, Property } from '../types/sap-types.js';
import { odataEntityUrl } from './odata-service-comparison.js';

function stringLiteral(value: string): string {
  const escaped = encodeURIComponent(value.replace(/'/g, "''")).replace(
    /[!'()*]/g,
    character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `'${escaped}'`;
}

/** Edm.DateTime is a wall-clock value without a timezone; never convert it through local time. */
function normalizeDateTime(value: string): string | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(\.\d{1,7})?)?)?$/.exec(value);
  if (!match) return undefined;
  const [, yearText, monthText, dayText, hourText = '00', minuteText = '00', secondText = '00', fraction = ''] = match;
  const year = Number(yearText), month = Number(monthText), day = Number(dayText);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const monthDays = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (year < 1753 || month < 1 || month > 12 || day < 1 || day > monthDays[month - 1] ||
      Number(hourText) > 23 || Number(minuteText) > 59 || Number(secondText) > 59) return undefined;
  return `${yearText}-${monthText}-${dayText}T${hourText}:${minuteText}:${secondText}${fraction}`;
}

function parameterLiteral(value: unknown, property: Property, version: 'v2' | 'v4' = 'v2'): string {
  if (property.type === 'Edm.String' && typeof value === 'string') {
    if (property.maxLength && value.length > Number(property.maxLength)) {
      throw new Error(`Parameter ${property.name} exceeds its maximum length`);
    }
    return stringLiteral(value);
  }
  if (property.type === 'Edm.Boolean' && typeof value === 'boolean') return String(value);
  if (version === 'v2' && property.type === 'Edm.DateTime' && typeof value === 'string') {
    const normalized = normalizeDateTime(value);
    if (normalized) return `datetime'${normalized}'`;
  }
  if (
    ['Edm.Byte', 'Edm.SByte', 'Edm.Int16', 'Edm.Int32', 'Edm.Int64'].includes(property.type) &&
    ((typeof value === 'number' && Number.isSafeInteger(value)) ||
      (typeof value === 'string' && /^-?\d+$/.test(value)))
  ) {
    return `${value}${version === 'v2' && property.type === 'Edm.Int64' ? 'L' : ''}`;
  }
  if (
    property.type === 'Edm.Decimal' &&
    (typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))) &&
    /^-?\d+(?:\.\d+)?$/.test(String(value))
  )
    return `${value}${version === 'v2' ? 'M' : ''}`;
  if (property.type === 'Edm.Guid' && typeof value === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    return version === 'v4' ? value : `guid'${value}'`;
  }
  if (version === 'v4' && property.type === 'Edm.Date' && typeof value === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  if (property.type === 'Edm.DateTimeOffset' && typeof value === 'string' &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
      Number.isFinite(Date.parse(value))) {
    const encoded = encodeURIComponent(value);
    return version === 'v4' ? encoded : `datetimeoffset'${encoded}'`;
  }
  throw new Error(
    `Invalid or unsupported value type for parameter ${property.name} (${property.type})`
  );
}

export function buildODataKeyPredicate(entity: EntityType, parameters: Record<string, unknown>,
  version: 'v2' | 'v4' = 'v2'): string {
  if (!entity.keys.length) throw new Error('Entity keys are missing from metadata');
  return entity.keys.map(key => {
    const property = entity.properties.find(candidate => candidate.name === key);
    if (!property || parameters[key] === undefined || parameters[key] === null) {
      throw new Error(`Missing key property: ${key}`);
    }
    return `${key}=${parameterLiteral(parameters[key], property, version)}`;
  }).join(',');
}

/** Resolve CDS parameters through metadata, without accepting arbitrary request paths. */
export function buildODataReadPath(
  service: ODataService,
  entity: EntityType,
  parameters: Record<string, unknown>
): string {
  const supplied = Object.keys(parameters).filter(
    key => !['session_id', 'auth_session_id'].includes(key)
  );
  const candidates = (service.metadata?.entityTypes || [])
    .filter(candidate => candidate.isParameterEntity)
    .flatMap(candidate =>
      candidate.navigationProperties
        .filter(navigation => navigation.type === `${entity.namespace}.${entity.name}`)
        .map(navigation => ({ source: candidate, navigation: navigation.name }))
    );

  if (!entity.isParameterEntity && candidates.length === 0) {
    if (supplied.length)
      throw new Error('This entity has no CDS parameter binding in its metadata');
    if (!entity.entitySet) throw new Error('Entity has no entity set');
    if (entity.addressable === false) throw new Error('Entity is not directly addressable');
    return odataEntityUrl(service.url, entity.entitySet);
  }

  const matches = entity.isParameterEntity
    ? [{ source: entity, navigation: undefined }]
    : candidates;
  if (matches.length !== 1) throw new Error('Ambiguous CDS parameter binding');
  const { source, navigation } = matches[0];
  if (!source.entitySet || source.keys.length === 0)
    throw new Error('CDS parameter keys are missing from metadata');
  const unknown = supplied.filter(key => !source.keys.includes(key));
  if (unknown.length) throw new Error(`Unknown CDS parameters: ${unknown.join(', ')}`);
  const missing = source.keys.filter(
    key => parameters[key] === undefined || parameters[key] === null
  );
  if (missing.length) throw new Error(`Missing CDS parameters: ${missing.join(', ')}`);
  const predicate = source.keys
    .map(key => {
      const property = source.properties.find(candidate => candidate.name === key);
      if (!property) throw new Error(`Missing property metadata for CDS parameter ${key}`);
      return `${key}=${parameterLiteral(parameters[key], property, service.odataVersion)}`;
    })
    .join(',');
  return odataEntityUrl(service.url, `${source.entitySet}(${predicate})${navigation ? `/${navigation}` : ''}`);
}
