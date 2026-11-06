// Local, uncommitted development override. SAP authentication stays unchanged.
export const LOCAL_SERVER_HOST = '127.0.0.1';

export const LOCAL_MCP_SCOPES = [
  'read',
  'write',
  'delete',
  'ui.forms',
  'ui.grids',
  'ui.dashboards',
  'ui.workflows',
  'ui.reports',
];

export function isLocalMcpAccessEnabled(): boolean {
  return process.env.MCP_LOCAL_NO_AUTH === 'true';
}

export function isLoopbackHttpOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) &&
      url.origin === value
    );
  } catch {
    return false;
  }
}
