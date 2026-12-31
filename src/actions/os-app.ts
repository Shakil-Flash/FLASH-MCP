import { winInputHelper } from './win-helper.js';

export type OsAppAction = 'list' | 'launch';

export async function executeOsApp(input: {
  action: OsAppAction;
  query?: string;
  name?: string;
  appId?: string;
}): Promise<Record<string, unknown>> {
  return winInputHelper.call('app', {
    action: input.action,
    query: input.query,
    name: input.name,
    appId: input.appId,
  });
}
