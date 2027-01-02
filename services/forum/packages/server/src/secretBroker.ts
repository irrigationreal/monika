import { EchsClient } from './echsClient';

import type { SecretGrantWriteDto } from '@irrigationreal/codex-forum-contracts';
import type { SecretBroker } from '@irrigationreal/codex-forum-core';

// Select once at boot. A transport failure must never split writes across stores.
export function createSecretBroker(legacy: SecretBroker, env: NodeJS.ProcessEnv): SecretBroker {
  const baseUrl = env['MONIKA_CREDENTIALD_BASE_URL'];
  const apiToken = env['MONIKA_CREDENTIALD_MANAGEMENT_TOKEN'];
  if (baseUrl === undefined && apiToken === undefined) return legacy;
  if (!baseUrl || !apiToken || apiToken.length < 32) throw new Error('Incomplete credentiald configuration');
  const url = new URL(baseUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.origin !== baseUrl.replace(/\/$/, '')) {
    throw new Error('Expected credentiald origin');
  }
  return new EchsClient({ baseUrl, apiToken });
}

async function credentialManagement(path: string, method: string, input?: unknown): Promise<Response> {
  const url = process.env['MONIKA_CREDENTIALD_BASE_URL'];
  const token = process.env['MONIKA_CREDENTIALD_MANAGEMENT_TOKEN'];
  if (!url || !token) throw new Error('Credential service unavailable');
  const response = await fetch(`${new URL(url).origin}/v1/${path}`, {
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(input ? { body: JSON.stringify(input) } : {}),
  });
  if (!response.ok) throw new Error('Credential operation rejected');
  return response;
}

export async function manageConnection(method: string, kind?: string, input?: unknown): Promise<unknown> {
  const response = await credentialManagement(`connections${kind ? `/${kind}` : ''}`, method, input);
  return response.json();
}

export async function manageSecretGrant(
  method: 'GET' | 'PUT' | 'DELETE',
  id?: string,
  input?: SecretGrantWriteDto
): Promise<unknown> {
  const response = await credentialManagement(
    id === undefined ? 'grants' : `grants/${encodeURIComponent(id)}`,
    method,
    input
  );
  return method === 'GET' ? response.json() : response.body?.cancel();
}
