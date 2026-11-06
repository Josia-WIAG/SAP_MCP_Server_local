import { ODataService } from '../types/sap-types.js';

function requestPath(value: string): string {
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) {
    throw new Error('Only local OData paths are allowed');
  }
  const url = new URL(value, 'https://odata.invalid');
  if (url.hash || url.origin !== 'https://odata.invalid') throw new Error('Invalid OData URL');
  // Reject ambiguous double encoding and path traversal, including encoded separators.
  if (/%25(?:2e|2f|5c|25)/i.test(url.pathname)) throw new Error('Ambiguous OData path');
  const pathname = decodeURIComponent(url.pathname);
  if (
    pathname.includes('\\') ||
    Array.from(pathname).some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127) ||
    pathname.split('/').some(segment => segment === '.' || segment === '..')
  ) {
    throw new Error('Invalid OData path');
  }
  if (pathname.split('/').some(segment => segment.toLowerCase() === '$batch')) {
    throw new Error('Batch requests are not permitted by the service access policy');
  }
  return pathname;
}

/** Never infer access from client-supplied IDs, URL fragments or matching name substrings. */
export function assertAllowedODataRequest(url: string, allowedServices: ODataService[]): void {
  const path = requestPath(url);
  if (
    !allowedServices.some(service => {
      const root = requestPath(service.url).replace(/\/$/, '');
      return path === root || path.startsWith(`${root}/`);
    })
  )
    throw new Error('OData request is outside the filtered service catalogue');
}
